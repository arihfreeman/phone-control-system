package com.phonecontrol.guard.ui

import androidx.compose.ui.graphics.Color

data class MonoPalette(
    val bg: Color,
    val surface: Color,
    val border: Color,
    val text: Color,
    val textMuted: Color,
    val buttonBg: Color,
    val buttonText: Color
)

object MonoTheme {
    val Dark = MonoPalette(
        bg = Color(0xFF000000),
        surface = Color(0xFF111111),
        border = Color(0xFF2B2B2B),
        text = Color(0xFFFFFFFF),
        textMuted = Color(0xFF8C8C8C),
        buttonBg = Color(0xFFFFFFFF),
        buttonText = Color(0xFF000000)
    )

    val Light = MonoPalette(
        bg = Color(0xFFFFFFFF),
        surface = Color(0xFFF5F5F5),
        border = Color(0xFFD9D9D9),
        text = Color(0xFF000000),
        textMuted = Color(0xFF595959),
        buttonBg = Color(0xFF000000),
        buttonText = Color(0xFFFFFFFF)
    )

    fun palette(darkMode: Boolean): MonoPalette = if (darkMode) Dark else Light
}
