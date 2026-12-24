package app.pixelroll.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.selection.toggleable
import app.pixelroll.android.R

/** A page behind another: its name, a way back, and what stays at the bottom, above the keyboard too. */
@Composable
fun Page(title: String, back: (() -> Unit)?, bottom: (@Composable ColumnScope.() -> Unit)? = null, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.background(MaterialTheme.colorScheme.background).statusBarsPadding().navigationBarsPadding().imePadding()) {
        Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            if (back != null) IconButton(back) { Sign(Icons.Back, stringResource(R.string.back)) }
            Text(title, Modifier.padding(start = if (back == null) 14.dp else 4.dp).semantics { heading() }, style = MaterialTheme.typography.titleLarge)
        }
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()), content = content)
        if (bottom != null) Column(Modifier.fillMaxWidth().padding(horizontal = EDGE, vertical = 12.dp), content = bottom)
    }
}

@Composable
fun Title(text: String, more: String? = null, icon: ImageVector? = null, tint: Color = Color.Unspecified) = Column(Modifier.padding(horizontal = EDGE, vertical = 8.dp)) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        if (icon != null) Box(Modifier.padding(end = 10.dp)) { Sign(icon, null, 30.dp, tint) }
        Text(text, Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineLarge, color = tint)
    }
    if (more != null) Text(more, Modifier.padding(top = 6.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
fun Line(title: String, more: String? = null, icon: ImageVector? = null, lead: (@Composable () -> Unit)? = null, tint: Color = Color.Unspecified, faint: Boolean = false, onClick: (() -> Unit)? = null, end: (@Composable () -> Unit)? = null, under: (@Composable () -> Unit)? = null) {
    Row(
        Modifier.fillMaxWidth().then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier).heightIn(min = 60.dp).padding(horizontal = EDGE, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) Box(Modifier.padding(end = 14.dp).size(42.dp).clip(CircleShape).background(MaterialTheme.colorScheme.secondaryContainer), Alignment.Center) { Sign(icon, null, 22.dp, MaterialTheme.colorScheme.primary) }
        if (lead != null) Box(Modifier.padding(end = 14.dp)) { lead() }
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleMedium, color = if (faint) MaterialTheme.colorScheme.onSurfaceVariant else tint)
            if (more != null) Text(more, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            under?.invoke()
        }
        if (end != null) end() else if (onClick != null) Sign(Icons.Go, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
fun Choice(title: String, on: Boolean, more: String? = null, lead: (@Composable () -> Unit)? = null, change: (Boolean) -> Unit) = Row(
    Modifier.fillMaxWidth().toggleable(on, role = Role.Switch, onValueChange = change).heightIn(min = 60.dp).padding(horizontal = EDGE, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
) {
    if (lead != null) Box(Modifier.padding(end = 14.dp)) { lead() }
    Column(Modifier.weight(1f)) {
        Text(title, style = MaterialTheme.typography.titleMedium)
        if (more != null) Text(more, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
    Switch(on, null)
}

private val tall = PaddingValues(vertical = 14.dp, horizontal = 20.dp)
@Composable fun Main(text: String, on: Boolean = true, onClick: () -> Unit) = Button(onClick, Modifier.fillMaxWidth().padding(vertical = 4.dp), on, contentPadding = tall) { Text(text) }
@Composable fun Second(text: String, onClick: () -> Unit) = OutlinedButton(onClick, Modifier.fillMaxWidth().padding(vertical = 4.dp), contentPadding = tall) { Text(text) }
@Composable fun Quiet(text: String, onClick: () -> Unit) = TextButton(onClick, Modifier.fillMaxWidth(), contentPadding = tall) { Text(text) }
@Composable fun Rule() = HorizontalDivider(Modifier.padding(horizontal = EDGE, vertical = 6.dp), color = MaterialTheme.colorScheme.outlineVariant)
@Composable fun Wrong(text: String) = Text(text, Modifier.padding(horizontal = EDGE, vertical = 8.dp), color = MaterialTheme.colorScheme.error)
