package app.pixelroll.android.wall

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

/** Our own drawings: a line of two on a field of 24, and a few that are filled. */
object Marks {
    private fun line(way: String, wide: Float = 2f) = ImageVector.Builder(defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f)
        .addPath(addPathNodes(way), stroke = SolidColor(Color.Black), strokeLineWidth = wide, strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round).build()
    private fun full(way: String) = ImageVector.Builder(defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f).addPath(addPathNodes(way), fill = SolidColor(Color.Black)).build()

    val Check = line("M5 12.500l4.500 4.500L19 7.500")
    val Up = line("M12 19V6M6 11l6-6 6 6")
    val Back = line("M19 12H5M11 6l-6 6 6 6")
    val Chev = line("M15 5l-7 7 7 7")
    val Go = line("M9 6l6 6-6 6")
    val Plus = line("M12 5v14M5 12h14")
    val Heart = line("M12 20s-7-4.500-7-10a4 4 0 0 1 7-2.500A4 4 0 0 1 19 10c0 5.500-7 10-7 10z")
    val Bin = line("M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13")
    val Safe = line("M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z")
    val Store = line("M4 5h16v6H4zM4 13h16v6H4zM8 8v.01M8 16v.01")
    val Phone = line("M7 3h10v18H7zM11 18h2")
    val Find = line("M4 10.500a6.500 6.500 0 1 0 13 0a6.500 6.500 0 1 0-13 0M15.500 15.500L20 20")
    val Copy = line("M9 9h11v11H9zM5 15V5h10")
    val Photo = line("M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 4")
    val Person = line("M8.500 8a3.500 3.500 0 1 0 7 0a3.500 3.500 0 1 0-7 0M5 20c0-4 3-6 7-6s7 2 7 6")
    val People = line("M6 9a3 3 0 1 0 6 0a3 3 0 1 0-6 0M3 19c0-3.500 2.500-5 6-5s6 1.500 6 5M16 6.500a3 3 0 0 1 0 5M18 14.500c2 .6 3 2 3 4.500")
    val Close = line("M6 6l12 12M18 6L6 18")
    val Minus = line("M5 12h14")
    val Archive = line("M4 5h16v4H4zM6 9v10h12V9M10 13h4")
    val Album = line("M4 8h12v12H4zM8 8V4h12v12h-4")
    val Place = line("M12 21s-6-6-6-11a6 6 0 0 1 12 0c0 5-6 11-6 11zM10 10a2 2 0 1 0 4 0a2 2 0 1 0-4 0")
    val Video = line("M3 6h12v12H3zM15 11l6-3v8l-6-3")
    val Sound = line("M4 10v4h3l5 4V6L7 10zM15 9.500a3.500 3.500 0 0 1 0 5M17.500 7a7 7 0 0 1 0 10")
    val Mute = line("M4 10v4h3l5 4V6L7 10zM16 10l4 4M20 10l-4 4")
    val Lock = line("M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3")
    val Link = line("M10 14l4-4M9 11l-2 2a3.500 3.500 0 0 0 5 5l2-2M15 13l2-2a3.500 3.500 0 0 0-5-5l-2 2")
    val Edit = line("M4 7h10M18 7h2M4 17h2M10 17h10M14 7a2 2 0 1 0 4 0a2 2 0 1 0-4 0M6 17a2 2 0 1 0 4 0a2 2 0 1 0-4 0")
    val Info = line("M3.500 12a8.500 8.500 0 1 0 17 0a8.500 8.500 0 1 0-17 0M12 11v5M12 8v.01")
    val View = line("M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z")
    val Sun = line("M8.500 12a3.500 3.500 0 1 0 7 0a3.500 3.500 0 1 0-7 0M12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600L7 7M17 17l1.400 1.400M18.400 5.600L17 7M7 17l-1.400 1.400")
    val Half = line("M4 12a8 8 0 1 0 16 0a8 8 0 1 0-16 0M12 4v16M12 8h6.500M12 12h8M12 16h6.500")
    val Drop = line("M12 3.500s6 6.500 6 10.500a6 6 0 0 1-12 0c0-4 6-10.500 6-10.500z")
    val Warm = line("M10 13.500V5a2 2 0 0 1 4 0v8.500a4 4 0 1 1-4 0zM12 9v8")
    val Crop = line("M7 3v14h14M3 7h14v14")
    val Looks = line("M4 8.500a4.500 4.500 0 1 0 9 0a4.500 4.500 0 1 0-9 0M11 15.500a4.500 4.500 0 1 0 9 0a4.500 4.500 0 1 0-9 0")
    val Undo = line("M8 5L4 9l4 4M4 9h10a5 5 0 0 1 0 10H8")
    val Bell = line("M6 16V11a6 6 0 0 1 12 0v5l1.500 2h-15zM10.500 21h3")
    val Down = line("M12 4v11M7 10l5 5 5-5M5 20h14")
    val Free = line("M4 12a8 8 0 1 0 8-8M12 12L7 7M4 4v4h4")
    val Card = line("M3 6h18v12H3zM3 10h18")
    val More = line("M6 12v.01M12 12v.01M18 12v.01", 3f)
    val Dots = line("M12 5v.01M12 12v.01M12 19v.01", 3f)
    val Tidy = line("M4 9h11v11H4zM8 6h11v11M7.500 14.500l2 2 3-3.500")
    val Calendar = line("M4 6h16v14H4zM4 10h16M8 3v4M16 3v4")
    val Camera = line("M3 8h4l2-3h6l2 3h4v11H3zM8.500 13a3.500 3.500 0 1 0 7 0a3.500 3.500 0 1 0-7 0")
    val Ai = line("M12 4l1.800 5.200L19 11l-5.200 1.800L12 18l-1.800-5.200L5 11l5.200-1.800zM19 16v4M17 18h4")
    val Box = line("M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8")
    val Gear = line("M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0M12 3v3M12 18v3M3 12h3M18 12h3M5.600 5.600l2.200 2.200M16.200 16.200l2.200 2.200M18.400 5.600l-2.200 2.200M7.800 16.200l-2.200 2.200")
    val Out = line("M14 5h5v5M19 5l-8 8M17 14v5H5V7h5")
    val HeartFull = full("M12 21s-8-5-8-11a5 5 0 0 1 8-3.500A5 5 0 0 1 20 10c0 6-8 11-8 11z")
    val PlayFull = full("M8 5l11 7-11 7z")
    val PauseFull = full("M7 5h3.500v14H7zM13.500 5H17v14h-3.500z")
    val PixelRoll = ImageVector.Builder(defaultWidth = 23.dp, defaultHeight = 32.dp, viewportWidth = 23f, viewportHeight = 32f).addPath(addPathNodes("M0 0h10.500v9.800H0zM12.500 0h5.600A4.900 4.900 0 0 1 23 4.900v4.900H12.500zM0 11.100h10.500v9.800H0zM12.500 11.100H23V16a4.900 4.900 0 0 1-4.900 4.900h-5.600zM0 22.200h10.500V32H0z"), fill = SolidColor(Color.Black)).build()
}
