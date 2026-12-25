package app.pixelroll.android.wall

import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import kotlin.math.roundToInt

/** Where the pictures come from. */
interface Pictures {
    /**
     * The best there is right now for a photo this wide, and asks for the right one. Read while
     * drawing: when a better one comes, whoever drew this draws again.
     */
    fun get(shot: Shot, px: Int): ImageBitmap?
}

/** A picture that fills a place, cut at the sides or at the top and bottom. */
fun DrawScope.fill(image: ImageBitmap, to: Rect, alpha: Float = 1f, filter: ColorFilter? = null) {
    if (to.width < 1 || to.height < 1) return
    val k = minOf(image.width / to.width, image.height / to.height)
    val w = (to.width * k).coerceAtMost(image.width.toFloat())
    val h = (to.height * k).coerceAtMost(image.height.toFloat())
    val left = to.left.roundToInt()
    val top = to.top.roundToInt()
    drawImage(
        image, IntOffset(((image.width - w) / 2).toInt(), ((image.height - h) / 2).toInt()), IntSize(w.toInt().coerceAtLeast(1), h.toInt().coerceAtLeast(1)),
        // Both edges are rounded, not the width: photos that touch then keep the same space between them.
        IntOffset(left, top), IntSize((to.right.roundToInt() - left).coerceAtLeast(1), (to.bottom.roundToInt() - top).coerceAtLeast(1)), alpha, colorFilter = filter,
    )
}

/** As large as it can be with nothing cut. */
fun fitIn(ratio: Float, room: Size): Size = if (ratio > room.width / room.height) Size(room.width, room.width / ratio) else Size(room.height * ratio, room.height)
