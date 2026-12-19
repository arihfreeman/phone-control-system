package com.phonecontrol.guard.service

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Intent
import android.net.VpnService
import android.os.Build
import android.os.ParcelFileDescriptor
import androidx.core.app.NotificationCompat
import com.phonecontrol.guard.PhoneControlApp
import com.phonecontrol.guard.core.DomainFilterEngine
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.nio.ByteBuffer
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Local DNS-intercepting VPN service:
 * - Captures all DNS queries on TUN interface (10.88.0.1) without routing full app traffic through a slow proxy.
 * - Blocks admin-chosen sites, built-in adult sites, and custom words with instant NXDOMAIN.
 * - Forwards allowed DNS queries via protect()ed UDP socket to Cloudflare Family DNS (1.1.1.3) or 1.1.1.1.
 * - Paired with Private DNS blocking in GuardAccessibilityService & Device Owner policy so it cannot be skipped.
 */
class FilterVpnService : VpnService() {

    private var vpnInterface: ParcelFileDescriptor? = null
    private var workerThread: Thread? = null
    private val dnsPool: ExecutorService = Executors.newFixedThreadPool(8)
    private lateinit var filterEngine: DomainFilterEngine

    override fun onCreate() {
        super.onCreate()
        filterEngine = DomainFilterEngine(this, PhoneControlApp.instance.prefs)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopVpn()
            stopSelf()
            return START_NOT_STICKY
        }
        startForegroundVpnNotification()
        startVpn()
        return START_STICKY
    }

    private fun startForegroundVpnNotification() {
        val nm = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val ch = NotificationChannel(
                VPN_CHANNEL_ID,
                "Web Filter",
                NotificationManager.IMPORTANCE_MIN
            )
            nm.createNotificationChannel(ch)
        }
        val notif = NotificationCompat.Builder(this, VPN_CHANNEL_ID)
            .setContentTitle("Phone Control")
            .setContentText("Web filter active")
            .setSmallIcon(android.R.drawable.ic_lock_lock)
            .setOngoing(true)
            .setSilent(true)
            .build()
        startForeground(VPN_NOTIF_ID, notif)
    }

    private fun startVpn() {
        if (vpnInterface != null && isRunning) return

        val builder = Builder()
            .setSession("PhoneControlFilter")
            .setMtu(1500)
            .addAddress(VPN_ADDRESS, 32)
            .addDnsServer(VPN_DNS_SERVER)
            .addRoute(VPN_DNS_SERVER, 32)

        // Exclude our own control app so Firebase sync never loops
        try {
            builder.addDisallowedApplication(packageName)
        } catch (_: Exception) {
        }

        val pfd = builder.establish() ?: return
        vpnInterface = pfd
        isRunning = true

        workerThread = Thread({
            runTunLoop(pfd)
        }, "FilterVpnLoop").apply { start() }
    }

    private fun runTunLoop(pfd: ParcelFileDescriptor) {
        val input = FileInputStream(pfd.fileDescriptor)
        val output = FileOutputStream(pfd.fileDescriptor)
        val writeLock = Any()
        val buffer = ByteArray(32767)

        while (isRunning && !Thread.currentThread().isInterrupted) {
            val length = try {
                input.read(buffer)
            } catch (_: Exception) {
                break
            }
            if (length <= 0) continue

            val packetCopy = buffer.copyOf(length)
            dnsPool.execute {
                handleIpv4UdpDnsPacket(packetCopy, output, writeLock)
            }
        }
    }

    private fun handleIpv4UdpDnsPacket(
        packet: ByteArray,
        output: FileOutputStream,
        writeLock: Any
    ) {
        if (packet.size < 28) return
        val version = (packet[0].toInt() shr 4) and 0x0F
        if (version != 4) return

        val ipHeaderLen = (packet[0].toInt() and 0x0F) * 4
        if (packet.size < ipHeaderLen + 8) return
        val protocol = packet[9].toInt() and 0xFF
        if (protocol != 17) return // UDP only

        val srcIp = packet.copyOfRange(12, 16)
        val dstIp = packet.copyOfRange(16, 20)
        val srcPort = ((packet[ipHeaderLen].toInt() and 0xFF) shl 8) or
            (packet[ipHeaderLen + 1].toInt() and 0xFF)
        val dstPort = ((packet[ipHeaderLen + 2].toInt() and 0xFF) shl 8) or
            (packet[ipHeaderLen + 3].toInt() and 0xFF)

        if (dstPort != 53) return

        val dnsOffset = ipHeaderLen + 8
        val dnsPayload = packet.copyOfRange(dnsOffset, packet.size)
        val domain = extractDnsQueryDomain(dnsPayload) ?: return

        val (blocked, _) = filterEngine.isDomainBlocked(domain)
        val dnsResponse: ByteArray = if (blocked) {
            buildNxDomainResponse(dnsPayload)
        } else {
            forwardDnsUpstream(dnsPayload) ?: return
        }

        val responsePacket = buildIpv4UdpPacket(
            srcIp = dstIp,
            dstIp = srcIp,
            srcPort = dstPort,
            dstPort = srcPort,
            payload = dnsResponse
        )

        synchronized(writeLock) {
            try {
                output.write(responsePacket)
            } catch (_: Exception) {
            }
        }
    }

    private fun extractDnsQueryDomain(dns: ByteArray): String? {
        if (dns.size < 13) return null
        val labels = mutableListOf<String>()
        var idx = 12
        while (idx < dns.size) {
            val len = dns[idx].toInt() and 0xFF
            if (len == 0) break
            if ((len and 0xC0) != 0) break
            idx++
            if (idx + len > dns.size) return null
            labels.add(String(dns, idx, len, Charsets.US_ASCII))
            idx += len
        }
        return if (labels.isEmpty()) null else labels.joinToString(".")
    }

    private fun buildNxDomainResponse(query: ByteArray): ByteArray {
        val resp = query.copyOf()
        if (resp.size >= 12) {
            // QR=1 (response), RD preserved
            resp[2] = ((resp[2].toInt() and 0x01) or 0x81).toByte()
            // RA=1, RCODE=3 (NXDOMAIN)
            resp[3] = 0x83.toByte()
            // Answer/Authority/Additional counts = 0
            resp[6] = 0; resp[7] = 0
            resp[8] = 0; resp[9] = 0
            resp[10] = 0; resp[11] = 0
        }
        return resp
    }

    private fun forwardDnsUpstream(dnsQuery: ByteArray): ByteArray? {
        val useFamilyDns = PhoneControlApp.instance.prefs.getGlobalRules().blockAdultSites
        val upstreamIp = if (useFamilyDns) "1.1.1.3" else "1.1.1.1"
        var socket: DatagramSocket? = null
        return try {
            socket = DatagramSocket()
            protect(socket)
            socket.soTimeout = 3000
            val address = InetAddress.getByName(upstreamIp)
            val sendPkt = DatagramPacket(dnsQuery, dnsQuery.size, address, 53)
            socket.send(sendPkt)

            val recvBuf = ByteArray(4096)
            val recvPkt = DatagramPacket(recvBuf, recvBuf.size)
            socket.receive(recvPkt)
            recvBuf.copyOf(recvPkt.length)
        } catch (_: Exception) {
            null
        } finally {
            socket?.close()
        }
    }

    private fun buildIpv4UdpPacket(
        srcIp: ByteArray,
        dstIp: ByteArray,
        srcPort: Int,
        dstPort: Int,
        payload: ByteArray
    ): ByteArray {
        val totalLen = 20 + 8 + payload.size
        val udpLen = 8 + payload.size
        val buf = ByteBuffer.allocate(totalLen)

        // IPv4 Header (20 bytes)
        buf.put(0x45.toByte()) // Version 4, IHL 5
        buf.put(0x00.toByte()) // DSCP/ECN
        buf.putShort(totalLen.toShort())
        buf.putShort(0) // Identification
        buf.putShort(0x4000.toShort()) // Don't Fragment
        buf.put(64.toByte()) // TTL
        buf.put(17.toByte()) // Protocol UDP
        buf.putShort(0) // Checksum placeholder
        buf.put(srcIp)
        buf.put(dstIp)

        // Compute IPv4 Header Checksum
        val arr = buf.array()
        val ipChecksum = ipv4Checksum(arr, 0, 20)
        arr[10] = ((ipChecksum shr 8) and 0xFF).toByte()
        arr[11] = (ipChecksum and 0xFF).toByte()

        // UDP Header (8 bytes)
        buf.position(20)
        buf.putShort(srcPort.toShort())
        buf.putShort(dstPort.toShort())
        buf.putShort(udpLen.toShort())
        buf.putShort(0) // UDP checksum optional for IPv4
        buf.put(payload)

        return arr
    }

    private fun ipv4Checksum(data: ByteArray, offset: Int, length: Int): Int {
        var sum = 0L
        var i = offset
        while (i < offset + length) {
            val high = (data[i].toInt() and 0xFF) shl 8
            val low = if (i + 1 < offset + length) (data[i + 1].toInt() and 0xFF) else 0
            sum += (high or low).toLong()
            i += 2
        }
        while ((sum shr 16) != 0L) {
            sum = (sum and 0xFFFF) + (sum shr 16)
        }
        return (sum.inv() and 0xFFFF).toInt()
    }

    private fun stopVpn() {
        isRunning = false
        workerThread?.interrupt()
        workerThread = null
        try {
            vpnInterface?.close()
        } catch (_: Exception) {
        }
        vpnInterface = null
    }

    override fun onRevoke() {
        stopVpn()
        super.onRevoke()
    }

    override fun onDestroy() {
        stopVpn()
        dnsPool.shutdownNow()
        super.onDestroy()
    }

    companion object {
        const val ACTION_STOP = "com.phonecontrol.guard.STOP_VPN"
        private const val VPN_ADDRESS = "10.88.0.2"
        private const val VPN_DNS_SERVER = "10.88.0.1"
        private const val VPN_CHANNEL_ID = "phone_control_vpn"
        private const val VPN_NOTIF_ID = 1002

        @Volatile
        var isRunning: Boolean = false
            private set
    }
}
