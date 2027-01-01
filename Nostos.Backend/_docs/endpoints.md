# Backend — Endpoints

## Overview

The backend uses ASP.NET Core **Minimal API** pattern. Endpoints are organized as static extension methods that register route groups. The product groups are mapped by `MapNostosProductEndpoints` in `Nostos.Product/Composition/NostosProductComposition.cs`; the SelfHosted executable (`Nostos.Backend/Composition/SelfHostedHttpPipeline.cs`) adds only the host-specific groups.

```csharp
// NostosProductComposition.cs — the shared product API
api.MapBooksEndpoints(policies);
if (policies.MapResumableBookUploadEndpoints) api.MapBookUploadEndpoints(policies);
api.MapAlignmentEndpoints(policies);
api.MapBookSyncEndpoints(policies);
api.MapProviderEndpoints(policies);
api.MapProviderSettingsEndpoints();
api.MapImportEndpoints();
if (policies.MapCalibreImportEndpoints) api.MapCalibreEndpoints(...);
api.MapLibraryChangesEndpoints();
api.MapNotesEndpoints();
api.MapNoteProcessingEndpoints();
api.MapCollectionsEndpoints();
api.MapReadingListEndpoints();
api.MapTopicsEndpoints();
api.MapWritingsEndpoints();
api.MapTranscriptionEndpoints();
api.MapReadAloudEndpoints();
api.MapAssistantEndpoints();
api.MapAiProviderSettingsEndpoints();
api.MapDeploymentCapabilitiesEndpoints();
api.MapMcpConnectedAppsEndpoints();
routes.MapCarrelProtocolEndpoints(...);
routes.MapRuelleProtocolEndpoints(...);
routes.MapMobileProtocolEndpoints(...);
api.MapCarrelManagementEndpoints(...);
api.MapManagedBackupEndpoints(...);
api.MapPortabilityEndpoints(policies);
api.MapMigrationEndpoints(policies);
api.MapOpdsEndpoints(...);
routes.MapNostosMcp(...);        // outside the revision filter: JSON-RPC

// SelfHostedHttpPipeline.cs — the host
app.MapBackupEndpoints();
app.MapExternalMediaEndpoints();
app.MapMcpAccessTokenEndpoints();
app.MapMcpOAuthEndpoints();
```

Some groups are mapped only when the host registers what they need:
book sync, resumable uploads, Calibre import, Carrel sync, managed backups,
migration and MCP all depend on a policy or service the host supplies.

## Endpoint Groups

| Group | Prefix | Notes |
| --- | --- | --- |
| Books | `/api/books` | Metadata, progress, locations, file, cover, ISBN lookup, reading-history import (`/api/books/imports`) and alignment anchors |
| Book sync | `/api/books/{textBookId}/sync/{audioBookId}` | Dense read-along sync map status, opt-in preparation, ETag-cached map download and deletion; host-gated (`IBookSyncAvailability` / `supportsBookSync`) |
| Resumable book uploads | `/api/books` | Part-based upload for a book whose file is large; host-gated |
| Providers | `/api/providers` | Browse external catalogues and start an acquisition |
| Provider settings | `/api/settings/providers` | Enable/disable sources, including disabled ones |
| Imports | `/api/imports` | "Imports in progress" feed |
| Calibre | `/api/calibre` | Read-only Calibre library import and its resumable upload |
| Library changes | `/api/library/changes` | Change feed that lets every open screen update live |
| Notes | `/api` | `books/{bookId}/notes` and `notes/{id}`, including passages and the daily `/notes/resurfaced` highlight |
| Note processing | `/api/notes` | Reprocess a note from its raw capture, and restore that capture |
| Collections | `/api/collections` | Flat list plus rename/move/delete |
| Reading list | `/api/reading-list` | "Next up" shelf for books not owned yet |
| Topics | `/api/topics`, `/api/concepts` | Same routes under both prefixes; `/api/concepts` is the pre-rename alias |
| Topic kinds | `/api/topic-kinds` | Reader-editable topic categories: at most 12, six seeded built-ins. |
| Writings | `/api/writings` | Writing Studio files, folders and sources |
| Assistant | `/api/assistant` | Ask Nostos turns, streaming, changesets and transcription |
| Read aloud | `/api/read-aloud` | Status and speech for the configured speech server |
| AI provider settings | `/api/settings/ai-provider` | Server-wide BYOK provider overrides |
| Runtime capabilities | `/api/runtime/capabilities` | What this deployment can do |
| MCP connected apps | `/api/mcp/apps` | Settings → Connected apps |
| Carrel | `/carrel/v1`, `/api/carrel` | Device sync protocol and its pairing/management routes |
| Ruelle | `/ruelle/v1` | E-reader sync protocol: pairing, library, files, topics, annotations and progress |
| Mobile | `/mobile/v1` | Paired phone sync protocol: capabilities, pairing, account id (with name, email and plan on a host that has accounts), library feed (ETag/304, `added_at`, book-edit fields, audiobook tracks/chapters/duration), collections (read and write), files and audiobook track ranges, covers (read and write), topics and topic kinds (sync and write), annotations (audio clips and paper-page quotes), progress (audiobook position in seconds), book creation, edit and delete, resumable book-file uploads, edition linking, the To read list (ETag/304, link and acquired), Ask Nostos (turn, changesets, voice transcription), read aloud (status, speech), read along (status, prepare, map, delete; host-gated), Writing Studio documents and kept notes (list, read, create, update, move, delete) and ISBN lookup |
| Managed backups | `/api/managed-backups` | Read-only hosted backup history; `501` without a provider |
| Portability | `/api/portability` | Portable export, Markdown export and import |
| Migration | `/api/portability/migration` | Preflight, jobs, resumable transfer, activation and recovery |
| OPDS | `/opds`, `/api/opds` | Catalogue feed and its Settings info route |
| MCP | `/mcp` | Model Context Protocol (Streamable HTTP) |
| Backup (host) | `/api/backup` | SelfHosted backup and restore |
| External media (host) | `/api/external-media` | Books read in place from a mounted folder |
| MCP access tokens / OAuth (host) | `/api/mcp/tokens`, `/oauth/*`, `/api/mcp/oauth` | SelfHosted credentials, sign-in for web AI apps, and the owner's approve/deny side |

### BooksEndpoints (`/api/books`)

All book routes forward to the canonical `ILibraryService` (issue #34): the
endpoint layer performs no repository writes and no title-matching logic.
Metadata routes use the service; the `locations`, `file`, and `cover` routes
keep their repository-backed implementations.

| Method   | Route             | Description                                        | Dependencies                                                     |
| -------- | ----------------- | -------------------------------------------------- | ---------------------------------------------------------------- |
| `GET`    | `/`               | List books (paginated, filtered, sorted, searched) | `ILibraryService`                                                |
| `GET`    | `/{id}`           | Get single book                                    | `ILibraryService`                                                |
| `POST`   | `/`               | Create-or-match book (legacy permissive)           | `ILibraryService`                                                |
| `PUT`    | `/{id}`           | Update book metadata                               | `ILibraryService`                                                |
| `PUT`    | `/{id}/progress`  | Update reading progress (validated 0–100)          | `ILibraryService`                                                |
| `GET`    | `/{id}/locations` | Get cached epub locations                          | `IBookRepository`                                                |
| `POST`   | `/{id}/locations` | Save epub locations                                | `IBookRepository`                                                |
| `DELETE` | `/{id}`           | Delete book + files (row first, then storage)      | `ILibraryService`, `IFileStorageService`                         |
| `POST`   | `/{id}/file`      | Upload book file (409 `book_has_file` unless `?replace=true`) | `IBookRepository`, `IFileStorageService`, `MediaMetadataService` |
| `GET`    | `/{id}/file`      | Download/stream book file                          | `IFileStorageService`                                            |
| `POST`   | `/{id}/cover`     | Upload cover image                                 | `IBookRepository`, `IFileStorageService`                         |
| `GET`    | `/{id}/cover`     | Download cover image                               | `IFileStorageService`                                            |
| `DELETE` | `/{id}/cover`     | Delete cover                                       | `IBookRepository`, `IFileStorageService`                         |
| `GET`    | `/lookup/{isbn}`  | Lookup metadata by ISBN (15s timeout)              | `BookLookupService`                                              |

`POST /` is the legacy-permissive create-or-match: an exact normalized
identity match returns the existing book (`200 OK`, `outcome: matched`),
otherwise a book is created (`201 Created` with `Location: /api/books/{id}`,
`outcome: created`). Ambiguity creates rather than asks — the strict
confirmation flow is used only by Ask Nostos. `PUT /{id}/progress` validates the
percentage 0–100 and aligns `FinishedAt` with the finished state. `DELETE
/{id}` returns `409 book_in_use` when a foreign key still references the book
(notes, for example): the row is deleted first and storage files are removed
only after the database row is gone, so a refused delete leaves the file in
place.

Errors are mapped by `LibraryHttpMapper` to Problem Details: `invalid_*` →
400, `*_not_found` → 404, the conflict family (`identity_conflict`,
`duplicate_identifier`, `confirmation_required`, `collection_name_conflict`,
`collection_cycle`, `collection_has_children`, `book_in_use`) → 409,
everything else → 422. `GET /lookup/{isbn}` rejects an invalid ISBN with 400
and returns 404 when no metadata is found. The metadata it returns carries an
empty `type`: a catalogue knows the edition, not the copy someone owns, so the
format is the caller's choice (and a create with no type is a metadata-only
ebook, never a physical book).

### ProviderEndpoints (`/api/providers`)

Read-only browsing of external catalogues, plus acquisition. Providers are
resolved from the `IProviderRegistry` through `IProviderEnablementService`, so a
disabled provider is answered exactly like an unknown one; the endpoint layer
never contacts a source directly and performs no library writes of its own
(issues #166/#167/#168, enablement in #774).

A client can only ever name **a provider, an item and an asset** — never a URL.
The provider resolves the actual download locations server-side, which is what
stops this surface from becoming an arbitrary-URL downloader.

| Method   | Route                            | Description                                                   | Dependencies                    |
| -------- | -------------------------------- | ------------------------------------------------------------- | ------------------------------- |
| `GET`    | `/`                              | List enabled providers with capabilities and rights notice     | `IProviderEnablementService`    |
| `GET`    | `/{providerId}/search`           | Search a source (`query`, `limit`, `offset`)                   | `IProviderSearch`               |
| `GET`    | `/{providerId}/items/{externalId}` | Normalized item detail                                      | `IProviderCatalog`              |
| `GET`    | `/{providerId}/items/{externalId}/cover` | Proxy a cover image (the browser never contacts the source) | `IProviderCatalog`, `IProviderContentDownloader` |
| `POST`   | `/{providerId}/acquire`          | Start an acquisition job; `202` with a job id                 | `IAcquisitionService`, `IAcquisitionJobManager` |
| `GET`    | `/acquisitions/{jobId}`          | Poll job state/stage/percent, resulting `bookId`, error code  | `IAcquisitionJobManager`        |
| `DELETE` | `/acquisitions/{jobId}`          | Cancel an in-flight job                                       | `IAcquisitionJobManager`        |

Provider failure codes are stable and carried through to the client, e.g.
`provider_unknown`, `provider_item_not_found`, `provider_asset_unavailable`,
`provider_response_invalid`, `provider_unavailable`, `download_failed`,
`media_tool_missing`, `assembly_failed`, `acquisition_conflict`. A successful
job that finds the work already present returns the **existing** book id rather
than creating a duplicate.

### ProviderSettingsEndpoints (`/api/settings/providers`)

The management surface for provider enablement (issue #774). Unlike every other
provider route, this one lists disabled sources so they can be turned back on.
`GET /api/providers` and provider-specific operations remain enabled-only.

| Method | Route            | Description                                                                | Dependencies               |
| ------ | ---------------- | -------------------------------------------------------------------------- | -------------------------- |
| `GET`  | `/`              | Every registered source with description, capabilities and effective state | `IProviderEnablementService` |
| `PUT`  | `/{providerId}`  | Store `{ "enabled": bool }`; missing field → 400 `invalid_provider_preference`, unregistered id → 404 `provider_unknown` | `IProviderEnablementService` |

### ManagedBackupEndpoints (`/api/managed-backups`)

Authenticated, read-only managed-backup history. A host without a provider
returns `501 Not Implemented`; capable hosts derive tenant scope from the
authenticated server-side identity. See `docs/managed-backups-contract.md` for
the response fields and retention semantics.

| Method | Route                  | Description                                                   | Dependencies          |
| ------ | ---------------------- | ------------------------------------------------------------- | --------------------- |
| `GET`  | `/api/managed-backups` | List the current customer's completed managed nightly backups | `IManagedBackupCatalog` |

### NotesEndpoints (`/api`)

| Method   | Route                   | Description                           | Dependencies                                                 |
| -------- | ----------------------- | ------------------------------------- | ------------------------------------------------------------ |
| `GET`    | `/books/{bookId}/notes` | List notes for a book                 | `INoteRepository`                                            |
| `GET`    | `/notes/resurfaced`     | One earlier highlight chosen by day   | `INoteService`                                               |
| `POST`   | `/books/{bookId}/notes` | Create note (+ topic processing)      | `IBookRepository`, `INoteRepository`, `NoteProcessorService` |
| `PUT`    | `/notes/{id}`           | Update note (+ topic re-processing)   | `INoteRepository`, `NoteProcessorService`                    |
| `DELETE` | `/notes/{id}`           | Delete note + topic links             | `INoteRepository`                                            |

### CollectionsEndpoints (`/api/collections`)

Routed through the canonical `ILibraryService` (issue #34).

| Method   | Route   | Description                   | Dependencies            |
| -------- | ------- | ----------------------------- | ----------------------- |
| `GET`    | `/`     | List all collections (flat)   | `ILibraryService`       |
| `GET`    | `/{id}` | Get single collection         | `ILibraryService`       |
| `POST`   | `/`     | Create collection             | `ILibraryService`       |
| `PUT`    | `/{id}` | Rename and/or move            | `ILibraryService`       |
| `DELETE` | `/{id}` | Delete (unlinks books)        | `ILibraryService`       |

`POST /` always returns `201 Created`; a sibling with the same normalized name
under the same parent returns the existing collection instead of a duplicate.
`PUT /{id}` performs the move and rename through the canonical service: a
move into its own descendant returns `409 collection_cycle` and a sibling
name collision at the destination returns `409 collection_name_conflict`.
`DELETE /{id}` unlinks the books in the collection (never deletes them) and
returns `409 collection_has_children` while the collection still has child
collections.

### TopicsEndpoints (`/api/topics`)

Mapped by `MapTopicsEndpoints()` in `Nostos.Product/Endpoints/TopicsEndpoints.cs`.
The same routes are also mapped under `/api/concepts` as a transition alias for
clients built before the rename; request and response bodies use the topic field
names on both prefixes.

| Method   | Route               | Description                                                          | Dependencies       |
| -------- | ------------------- | -------------------------------------------------------------------- | ------------------ |
| `GET`    | `/`                 | List all topics (with usage counts); `?search=` searches their notes | `ITopicRepository` |
| `GET`    | `/stats`            | Aggregate topic, reference and single-note counts, plus most used    | `ITopicRepository` |
| `GET`    | `/{id}`             | Get topic detail (with all linked notes)                             | `ITopicRepository` |
| `GET`    | `/{id}/related`     | Topics that share notes with this one                                | `ITopicRepository` |
| `GET`    | `/{id}/writings`    | Writings citing the topic's notes (`?limit=`, default 5, max 500)    | `ITopicRepository` |
| `GET`    | `/graph`            | Whole-brain topic co-occurrence graph                                | `ITopicRepository` |
| `PUT`    | `/kind`             | Set or clear one kind on 1–500 topics (source `reader`); `kindId: null` clears both kind and source | `ITopicRepository` |
| `PUT`    | `/{id}`             | Rename (merges into an existing topic of that name)                  | `ITopicRepository` |
| `PUT`    | `/{id}/description` | Set or clear the reader's description (max 4000 characters)          | `ITopicRepository` |
| `POST`   | `/{id}/merge`       | Merge this topic into `targetId`                                     | `ITopicRepository` |
| `DELETE` | `/{id}`             | Delete topic + note links (its `[[ ]]` references become plain text) | `ITopicRepository` |
| `POST`   | `/link`             | Link named topics to notes (creates any new topic)                   | `INoteService`     |
| `POST`   | `/unlink`           | Unlink named topics from notes                                       | `INoteService`     |

### Topic kinds (`/api/topic-kinds`)

Mapped by `MapTopicKindRoutes()` inside `MapTopicsEndpoints()` (`Nostos.Product/Endpoints/TopicsEndpoints.cs`). A library holds at most 12 kinds; each has a unique folded name and a unique palette key (`kind-1` … `kind-12`). Six built-ins are seeded (Person, Idea, Place, Work, Event, Field) and can be renamed, recoloured or deleted like any other kind. Responses are `TopicKindDto`; bodies are `CreateTopicKindDto`, `UpdateTopicKindDto` and `ReorderTopicKindsDto`. Assigning kinds to topics is `PUT /api/topics/kind` in the Topics table.

| Method   | Route      | Description                                                                 | Dependencies       |
| -------- | ---------- | --------------------------------------------------------------------------- | ------------------ |
| `GET`    | `/`        | List kinds in sort order with the number of topics using each (`TopicKindDto[]`) | `ITopicRepository` |
| `POST`   | `/`        | Create a kind; `201` with the kind, `409` duplicate name or colour, `422` at the 12-kind limit | `ITopicRepository` |
| `PUT`    | `/order`   | Replace the whole order; `409` unless `ids` names every kind exactly once    | `ITopicRepository` |
| `PUT`    | `/{id}`    | Update name, colour and/or sort order; `swapColor` exchanges two colours; `404` unknown, `409` conflict | `ITopicRepository` |
| `DELETE` | `/{id}`    | Delete a kind; its topics become untyped (`kindId` and `kindSource` cleared); `204` or `404` | `ITopicRepository` |

### WritingsEndpoints (`/api/writings`)

| Method   | Route        | Description                               | Dependencies         |
| -------- | ------------ | ----------------------------------------- | -------------------- |
| `GET`    | `/`          | List all writings (flat)                  | `IWritingRepository` |
| `GET`    | `/{id}`      | Get document content                      | `IWritingRepository` |
| `POST`   | `/`          | Create folder or document                 | `IWritingRepository` |
| `PUT`    | `/{id}`      | Update name/content                       | `IWritingRepository` |
| `PUT`    | `/{id}/move` | Move to new parent (with cycle detection) | `IWritingRepository` |
| `DELETE` | `/{id}`      | Delete (cascade children)                 | `IWritingRepository` |

### OpdsEndpoints (`/opds`)

Unauthenticated by design (see the OPDS section of `docs/api-reference.md`);
mapped only when `Opds:Enabled` is true, which is the default.

| Method | Route             | Description                                      | Dependencies      |
| ------ | ----------------- | ------------------------------------------------ | ----------------- |
| `GET`  | `/`               | OPDS 1.2 acquisition feed, one page (`?page=N`)  | `IBookRepository` |
| `GET`  | `/api/opds/info`  | Catalog state + address for Settings (always mapped) | —             |

### MCP (`/mcp`)

Model Context Protocol, Streamable HTTP, mapped by `MapNostosProductEndpoints` only when the host registers the `NostosMcp` authorization policy. Tools and citations: [`docs/api-reference.md`](../../docs/api-reference.md#mcp--mcp-issue-1467).

### BackupEndpoints (`/api/backup`)

| Method     | Route            | Description                                | Dependencies                   |
| ---------- | ---------------- | ------------------------------------------ | ------------------------------ |
| `GET`      | `/status`        | Get last backup time and scheduled status   | `IBackupService`               |
| `GET`      | `/settings`      | Get current retention and interval settings | `IBackupService`               |
| `PUT`      | `/settings`      | Update backup configuration                | `IBackupService`               |
| `POST`     | `/trigger`       | Manually start a backup immediately        | `IBackupService`               |
| `POST`     | `/restore/{id}`  | Restore library from a specific archive     | `IBackupService`               |
| `GET`      | `/history`       | List all backup records                    | `IBackupService`               |
| `DELETE`   | `/history/{id}`  | Delete a backup record and its archive file | `IBackupService`               |
| `GET`      | `/download/{id}` | Stream `.nostos` archive to browser        | `IBackupService`               |
| `POST`     | `/import`        | Scan `/backups` folder for untracked files | `IBackupService`               |
| `GET`      | `/progress`      | Real-time step-by-step progress tracking   | `BackupSettingsProvider`       |

## Maintenance Mode Middleware

`LibraryMaintenanceMiddleware` takes shared operation leases for `/api`, `/opds`, `/mcp`, and database readiness. It holds them through complete response streaming and request-scope disposal. New operations are refused while the single coordinator drains or holds exclusive maintenance. GET `/api/backup/progress`, process liveness and static UI remain available without opening the library. The backup restore endpoint delegates admission to `BackupService` for its shared-to-exclusive handoff.

- **Status Code:** 503 Service Unavailable
- **Response:** `{"code": "migration_activation_busy", "error": "The library is in maintenance. Try again later."}`; `Retry-After: 5`.
- **Purpose:** Drains existing DB/file operations before restore or later migration cutover; new requests cannot straddle the exclusive window.

## Cycle Detection

`WritingsEndpoints` implements cycle detection when moving items, and the
canonical library service does the same for collection moves:

```
1. Check: target parent != self
2. Walk ancestors: starting from target parent, follow ParentId chain
3. If any ancestor == moving item's ID → reject
```

`WritingsEndpoints` rejects with 400; collection moves return
`409 collection_cycle` (Problem Details via `LibraryHttpMapper`). This
prevents a folder or collection from being moved into its own descendant
(which would create an infinite loop).

## Mapping

DTO ↔ Model conversion is handled by `MappingExtensions` (extension methods):

| Direction   | Methods                                     |
| ----------- | ------------------------------------------- |
| Model → DTO | `ToDto()`, `ToContentDto()`                 |
| DTO → Model | `ToModel()`, `ToModel(bookId)`              |
| Update      | `Apply(dto)` — patches only non-null fields |

The `Apply` pattern supports partial updates: only fields present in the DTO are applied, preserving existing values for omitted fields.
