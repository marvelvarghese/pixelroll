package app.pixelroll.engine

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray

// The shapes of packages/contracts (auth.ts, photos.ts, membership.ts) that the
// app reads. Only what it uses; a field it does not know is passed over.

@Serializable data class User(val id: String, val email: String, val displayName: String? = null, val lastOrgSlug: String? = null)
@Serializable
data class LoginStarted(val challengeId: String, val delivery: Delivery? = null) {
    /** Stage sends no email and gives the code here. Prod never does. */
    @Serializable data class Delivery(val code: String? = null)
}
@Serializable data class SignedIn(val token: String, val expiresAt: String, val user: User, val renewalToken: String? = null, val deviceId: String? = null)
@Serializable data class SecurityEvent(val id: String, val eventType: String, val metadata: JsonObject = JsonObject(emptyMap()))
@Serializable data class SecurityEvents(val securityEvents: List<SecurityEvent> = emptyList())
@Serializable data class Renewed(val token: String, val renewalToken: String, val deviceId: String)
/** `current` is the phone that asks. */
@Serializable data class Device(val id: String, val name: String, val lastUsedAt: String, val current: Boolean = false)
@Serializable data class Provider(val id: String, val displayName: String)
@Serializable data class Providers(val providers: List<Provider>)
@Serializable data class Org(val id: String, val name: String, val slug: String)
@Serializable data class Orgs(val organizations: List<Org> = emptyList())

@Serializable data class Library(val id: String, val name: String, val role: String, val homeConnectionId: String? = null, val encryption: JsonElement? = null)
@Serializable data class Setup(val libraries: List<Library>)

@Serializable data class Copies(val verified: Int, val wanted: Int, val reason: String? = null)

@Serializable
data class Asset(
    val id: String,
    val libraryId: String,
    val ownerId: String,
    val kind: String,
    val mime: String,
    val sizeBytes: Long,
    /** SHA-1 of what is stored. A server that is not up to date gives none. */
    val checksum: String? = null,
    val encrypted: JsonElement? = null,
    val originalName: String? = null,
    val takenAt: String,
    val width: Int? = null,
    val height: Int? = null,
    val durationMs: Long? = null,
    val favourite: Boolean = false,
    val visibility: String = "timeline",
    val trashedAt: String? = null,
    val replicaState: String,
    val copies: Copies,
    val thumbnail: String = "pending",
    val playback: String? = null,
    val motion: Boolean = false,
) {
    /** The file's own, which an encrypted photo's is not. */
    val sha1: String? get() = checksum?.lowercase().takeIf { encrypted == null }
}

@Serializable
data class Album(
    val id: String,
    val ownerId: String,
    val name: String,
    /** owner, editor (adds and removes photos) or viewer. */
    val role: String,
    val shared: Boolean = false,
    val assetCount: Int = 0,
    val coverAssetId: String? = null,
) {
    val mayAdd: Boolean get() = role != "viewer"
}
/** What a change to many photos did. `refused`: not theirs to change, or gone. */
data class Did(val done: List<String>, val refused: Int)
@Serializable internal data class Viewed(val assets: Map<String, JsonElement>)
@Serializable internal data class Added(val added: List<String>, val refused: List<String>)
@Serializable internal data class Removed(val removed: List<String>)
@Serializable internal data class Acted(val changed: List<String>, val refused: List<String>)
@Serializable internal data class Emptied(val more: Boolean = false)
@Serializable internal data class Updated(@Serializable(with = Readable::class) val assets: List<Asset>, val refused: List<String>)

@Serializable data class UploadedAsset(val asset: Asset, val duplicate: Boolean = false)

@Serializable
data class NewUpload(
    val filename: String,
    val type: String?,
    val sizeBytes: Long,
    val checksum: String,
    val takenAt: String,
    val folder: String? = null,
    val deviceId: String? = null,
    val deviceAssetId: String? = null,
)

@Serializable data class UploadError(val code: String, val message: String)

@Serializable
data class Upload(
    val id: String,
    val state: String,
    val sizeBytes: Long,
    val partBytes: Long,
    val receivedBytes: Long,
    val parts: List<Int>? = null,
    val direct: Boolean = false,
    val sendBytes: Long = 0,
    val error: UploadError? = null,
    val asset: Asset? = null,
    val duplicate: Boolean = false,
) {
    /** False while its storage does not answer: then nothing here says how far it is. */
    val known: Boolean get() = partBytes > 0
    val partCount: Int get() = ((sizeBytes + partBytes - 1) / partBytes).toInt()
    fun partEnd(n: Int): Long = minOf(sizeBytes, n * partBytes)
    /** Bytes the storage has, in whichever order they came. */
    val held: Long get() = parts?.sumOf { partEnd(it) - (it - 1) * partBytes } ?: receivedBytes
}

@Serializable data class Started(val duplicate: Boolean, val upload: Upload? = null, val asset: Asset? = null)
@Serializable data class PartLink(val n: Int, val url: String)
@Serializable data class Links(val kind: String, val parts: List<PartLink> = emptyList(), val url: String? = null, val sendBytes: Long = 0)

@Serializable data class Replicas(val underReplicated: Int, val lastCopy: Int, val lost: Int)
@Serializable data class Health(val status: String, val replicas: Replicas? = null)

@Serializable
data class Connection(
    val id: String,
    val provider: String,
    val label: String,
    val account: String? = null,
    val role: String,
    val state: String,
    val breakerReason: String? = null,
    val usedBytes: Long? = null,
    val quotaUsed: Long? = null,
    val quotaTotal: Long? = null,
    val capBytes: Long? = null,
    val nearlyFull: Boolean = false,
)

@Serializable data class NewConnection(val provider: String, val label: String, val role: String, val credentials: Map<String, String>)

/** One photo, or null where this app cannot read what the server says of it. */
fun readable(e: JsonElement): Asset? = try { json.decodeFromJsonElement(Asset.serializer(), e) } catch (_: IllegalArgumentException) { null }

/** One photo that cannot be read is left out, and the others are there all the same. */
internal object Readable : KSerializer<List<Asset>> {
    private val all = ListSerializer(Asset.serializer())
    override val descriptor = all.descriptor
    override fun serialize(encoder: Encoder, value: List<Asset>) = all.serialize(encoder, value)
    override fun deserialize(decoder: Decoder) = (decoder as JsonDecoder).decodeJsonElement().jsonArray.mapNotNull(::readable)
}

@Serializable data class AssetList(@Serializable(with = Readable::class) val data: List<Asset>, val meta: Meta = Meta()) { @Serializable data class Meta(val cursor: String? = null) }
@Serializable data class Change(val kind: String, val id: String? = null, val op: String? = null, val asset: JsonElement? = null) {
    val readable: Asset? get() = asset?.let(::readable)
}
@Serializable data class Changes(val changes: List<Change>, val cursor: String, val more: Boolean = false, val reset: Boolean = false)

@Serializable internal data class Envelope<T>(val data: T)
@Serializable internal data class Failure(@SerialName("error") val error: Body? = null) { @Serializable data class Body(val code: String = "unknown", val message: String = "") }
