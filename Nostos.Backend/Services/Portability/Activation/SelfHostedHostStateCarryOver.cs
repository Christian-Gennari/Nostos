using Nostos.Backend.Data.Models;

namespace Nostos.Backend.Services.Portability.Activation;

internal enum HostStateCarryOverKind
{
    /// <summary>Rows are copied from the live database into the candidate at finalization.</summary>
    Carry,

    /// <summary>Rows are deliberately not copied; the rationale records why.</summary>
    Clear,
}

/// <summary>
/// One explicit portability decision for an entity the completeness inventory
/// classifies as excluded host operational state (not portable library content).
/// Activation replaces portable state only, so every excluded entity must have a
/// carry-over decision; <c>SelfHostedHostStateCarryOverTests</c> fails when a new
/// excluded entity appears without one.
/// </summary>
internal sealed record HostStateCarryOverDecision(
    Type EntityType,
    HostStateCarryOverKind Kind,
    string Rationale)
{
    internal string EntityName => EntityType.Name;
}

/// <summary>
/// The candidate database's host-state decision list, derived from the portability
/// completeness inventory. The candidate is built from a fresh bootstrap plus the
/// prepared portable payload, so unlike a whole-file clone this registry is what
/// decides which installation-local operational state survives activation.
/// <c>Carry</c> rows are copied from a live snapshot under the exclusive
/// maintenance lease; <c>Clear</c> rows are deliberately dropped.
/// </summary>
internal static class SelfHostedHostStateCarryOver
{
    /// <summary>
    /// Every entity <c>PortableCompletenessInventoryTests</c> explicitly excludes
    /// must appear exactly once. Adding an excluded entity to the EF model
    /// without a decision here fails the inventory-tied test.
    /// </summary>
    internal static IReadOnlyList<HostStateCarryOverDecision> Decisions { get; } =
    [
        new(
            typeof(NoteImportBatch),
            HostStateCarryOverKind.Clear,
            "Import undo batches describe notes of the replaced library generation; a whole-library replacement must not leave stale batches that claim ownership of the new generation."),
        new(
            typeof(BookUploadSessionRecord),
            HostStateCarryOverKind.Clear,
            "In-flight book-file uploads (#1266) target books of the replaced library generation; a matching book GUID is not the same book after a whole-library replacement, so sessions are cleared and their staging is swept as orphaned."),
        new(
            typeof(BookUploadPartReceiptRecord),
            HostStateCarryOverKind.Clear,
            "Part receipts belong to the book-upload sessions above and are cleared with them."),
        new(
            typeof(NoteImportBatchNote),
            HostStateCarryOverKind.Clear,
            "Undo batch-to-note links carry the old generation's note identity. A matching GUID is not provenance into the imported library, so all links are cleared with their batches."),
        new(
            typeof(BookImportBatch),
            HostStateCarryOverKind.Clear,
            "Reading-history import batches describe what to take back out of the replaced library generation. A matching book GUID is not the same book after a whole-library replacement, so the batches and their rows are cleared."),
        new(
            typeof(BookImportBatchBook),
            HostStateCarryOverKind.Clear,
            "Reading-history batch rows hold book, reading-list and note ids of the replaced generation; they are cleared with their batches."),
        new(
            typeof(AlignmentAnchorModel),
            HostStateCarryOverKind.Clear,
            "Derived audiobook/ebook anchors hold foreign keys to the old generation's books and are bound to its file revisions. They are rebuilt on demand, so none are carried into the imported library."),
        new(
            typeof(BookSyncAlignmentModel),
            HostStateCarryOverKind.Clear,
            "Derived audiobook/ebook sync map jobs and metadata hold foreign keys to the old generation's books and are bound to its file revisions. They are regenerated on demand, so none are carried into the imported library."),
        new(
            typeof(WritingCitationModel),
            HostStateCarryOverKind.Clear,
            "The notes a writing cites are derived from its content and hold foreign keys to the old generation's writings and notes. The candidate rebuilds them from the imported writings while it is materialized, so none are carried."),
        new(
            typeof(ExternalMediaLinkModel),
            HostStateCarryOverKind.Clear,
            "References to files in the mounted folder hold foreign keys to the old generation's books. An imported library arrives with its media as stored files, so no reference describes it and none is carried."),
        new(
            typeof(AiProviderSettingsModel),
            HostStateCarryOverKind.Carry,
            "Host credentials and provider configuration are deployment-local, contain no foreign key, and must never be imported from a portable archive."),
        new(
            typeof(ReadwiseConnectionModel),
            HostStateCarryOverKind.Clear,
            "The Readwise token and its updatedAfter watermark (issue #1525) belong to the replaced library generation: keeping the watermark would skip books the imported library has never seen, and a portable archive must never carry the credential."),
        new(
            typeof(McpAccessTokenModel),
            HostStateCarryOverKind.Carry,
            "Access tokens for connected AI apps (#1469) are host credentials with no foreign key; replacing the library must not disconnect the apps the owner set up, and a portable archive never carries them."),
        new(
            typeof(McpOAuthGrantModel),
            HostStateCarryOverKind.Carry,
            "AI apps the owner approved over OAuth (#1470) are host credentials with no foreign key; replacing the library must not disconnect them, and a portable archive never carries them."),
        new(
            typeof(McpOAuthTokenModel),
            HostStateCarryOverKind.Carry,
            "Hashes of those apps' access and refresh tokens; the only foreign key targets McpOAuthGrantModel, which is also carried (listed first)."),
        new(
            typeof(ProviderPreferenceModel),
            HostStateCarryOverKind.Carry,
            "Provider enablement choices are deployment-local configuration with no foreign key; replacing the library must not reset which free sources the user turned on or off."),
        new(
            typeof(BackupRecord),
            HostStateCarryOverKind.Carry,
            "Local backup history references deployment-specific archives, has no foreign key, and intentionally may describe older library generations."),
        new(
            typeof(LibraryCommandReceipt),
            HostStateCarryOverKind.Carry,
            "Pure idempotency key plus stored response; no foreign key or id column references portable state. Carrying it prevents a pre-activation retry from replaying a library mutation against the imported generation."),
        new(
            typeof(NoteCommandReceipt),
            HostStateCarryOverKind.Carry,
            "Pure idempotency key plus stored result; no foreign key or id column references portable state. Carrying it prevents a pre-activation note command from replaying against the imported generation."),
        new(
            typeof(LibraryState),
            HostStateCarryOverKind.Carry,
            "Singleton revision row is host infrastructure with no foreign key; finalization advances the revision from the authoritative live value so the candidate represents the newly activated portable state."),
        new(
            typeof(MigrationJobRecord),
            HostStateCarryOverKind.Carry,
            "Migration job lifecycle rows reference only migration operational records (and opaque staging identifiers), and include the job performing this activation. Finalized from the live snapshot after the job transition."),
        new(
            typeof(MigrationSessionRecord),
            HostStateCarryOverKind.Carry,
            "Transfer session bookkeeping; its only foreign key targets MigrationJobRecord, which is also carried."),
        new(
            typeof(MigrationChunkReceiptRecord),
            HostStateCarryOverKind.Carry,
            "Accepted transfer receipts; the foreign key targets MigrationSessionRecord, which is also carried."),
        new(
            typeof(MigrationExportArtifactRecord),
            HostStateCarryOverKind.Carry,
            "Export artifact retention metadata; the foreign key targets MigrationJobRecord, and storage keys refer to host export files outside the library."),
        new(
            typeof(MigrationStorageReservationRecord),
            HostStateCarryOverKind.Carry,
            "Storage admission and reservation accounting; no foreign key and no portability semantics, so it must survive the replacement unchanged."),
        new(
            typeof(CarrelDeviceModel),
            HostStateCarryOverKind.Carry,
            "A paired Carrel writing device (WP8) is a host credential stored only as a token hash, with no foreign key. Replacing the library must not unpair the device the owner set up, and a portable archive never carries it."),
        new(
            typeof(CarrelPairingModel),
            HostStateCarryOverKind.Clear,
            "Pairing attempts (WP8) are short-lived handoffs tied to the generation they were approved for; a code waiting when the library is replaced must not carry a token into the imported one."),
        new(
            typeof(CarrelFileModel),
            HostStateCarryOverKind.Clear,
            "The Carrel file map (WP8) points at the replaced generation's Writing Studio drafts by id. A matching GUID is not the same draft after a whole-library replacement, so the map is cleared and rebuilt from the imported drafts."),
        new(
            typeof(CarrelLibraryItemModel),
            HostStateCarryOverKind.Clear,
            "The Carrel library feed's exported-note memory (WP8) names notes of the replaced generation. It is derived bookkeeping, so it is cleared and rebuilt from the imported notes."),
        new(
            typeof(CarrelSyncStateModel),
            HostStateCarryOverKind.Clear,
            "The Carrel change cursors (WP8) belong to the replaced feed generation. Clearing them makes every paired device pull the imported library from the start instead of being told only about changes after a cursor that no longer means anything."),
        new(
            typeof(RuelleBookFileHashModel),
            HostStateCarryOverKind.Clear,
            "The Ruelle file-hash cache describes the replaced generation's stored book files. It is derived, so it is cleared and rebuilt from the imported files on the next library request."),
        new(
            typeof(RuelleTombstoneModel),
            HostStateCarryOverKind.Clear,
            "Ruelle deletion tombstones name books, notes and topics of the replaced generation. The imported generation has its own rows, so old tombstones must not delete anything the paired device downloads from it."),
        new(
            typeof(DiscoverSettingsModel),
            HostStateCarryOverKind.Clear,
            "Discover browsing preferences store excluded collection ids and dismissed pick keys from the replaced library generation; clearing resets Discover cleanly for the imported library."),
    ];

    internal static IReadOnlyList<HostStateCarryOverDecision> CarryDecisions { get; } =
        Decisions.Where(decision => decision.Kind == HostStateCarryOverKind.Carry).ToArray();
}
