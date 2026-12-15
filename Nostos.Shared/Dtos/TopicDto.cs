namespace Nostos.Shared.Dtos;

// For the list
public record TopicDto(
    Guid Id,
    string Name,
    int UsageCount,
    int NoteMatchCount = 0,
    string? NoteMatchSnippet = null,
    // APPENDED: the reader's own words about the topic.
    string? Description = null,
    // APPENDED (issue #1767): optional topic kind classification and source.
    Guid? KindId = null,
    string? KindSource = null);

/// <summary>One page of topics for the assistant's paged classification read.</summary>
public record TopicPageDto(
    IReadOnlyList<TopicDto> Items,
    int Page,
    int PageSize,
    int Total,
    int TotalPages,
    int UnkindedTotal,
    // APPENDED (issue #1770 review): the next page to ask for, or null on the
    // last one, so a reader never has to compute it from the totals.
    int? NextPage = null);

// For the detail view
public record TopicDetailDto(Guid Id, string Name, List<NoteContextDto> Notes);

public record TopicStatsDto(
    int TotalTopics,
    int TotalReferences,
    int SingleNoteTopics,
    string? MostUsedName,
    int MostUsedCount
);

public record RelatedTopicDto(Guid Id, string Name, int SharedNotes, List<Guid> SharedNoteIds);

// UPDATED: Added SelectedText and CfiRange
public record NoteContextDto(
    Guid NoteId,
    string Content,
    string? SelectedText,
    string? CfiRange,
    Guid BookId,
    string BookTitle,
    DateTime CreatedAt,
    string SourceAnchorKind = "unknown",
    string? SourceAnchorValue = null,
    bool AnchorVerified = false,
    // APPENDED (issue #861): the note's highlighter pen, by name.
    string? HighlightColour = null,
    // APPENDED (issue #1014): a passage. SelectedText is only its opening.
    string Kind = "note",
    string? PassageTitle = null,
    string? PassageEnd = null,
    int? PassageWordCount = null,
    // APPENDED (issue #1038): the book's author, so a quote can name who said it.
    string? BookAuthor = null,
    // APPENDED (issue #1887): the anchor lost its place after a file replace.
    bool AnchorNeedsRepin = false
);

// For the whole-brain knowledge graph
public record TopicGraphNodeDto(
    Guid Id,
    string Name,
    int UsageCount,
    // APPENDED (issue #1767): optional topic kind id for map colouring.
    Guid? KindId = null);
public record TopicGraphEdgeDto(Guid SourceId, Guid TargetId, int SharedNotes);
public record TopicGraphDto(List<TopicGraphNodeDto> Nodes, List<TopicGraphEdgeDto> Edges);

public record TopicKindDto(
    Guid Id,
    string Name,
    string ColorKey,
    int SortOrder,
    DateTime CreatedAt,
    int TopicCount = 0);

public record CreateTopicKindDto(string Name, string ColorKey);

public record UpdateTopicKindDto(
    string? Name = null,
    string? ColorKey = null,
    int? SortOrder = null,
    bool SwapColor = false);

/// <summary>
/// Body of <c>PUT /api/topic-kinds/order</c>: every kind's id, in the order the
/// reader now sees them. It must name exactly the kinds that exist, once each.
/// </summary>
public record ReorderTopicKindsDto(IReadOnlyList<Guid>? Ids);

public record SetTopicsKindDto(IReadOnlyList<Guid> TopicIds, Guid? KindId);

public record SetTopicsKindResultDto(
    IReadOnlyList<Guid> UpdatedTopicIds,
    Guid? KindId,
    string? KindSource,
    // APPENDED (issue #1771): per-outcome ids for a mixed batch. Null on the
    // reader's single-kind endpoint response, which reports only UpdatedTopicIds.
    IReadOnlyList<Guid>? SetTopicIds = null,
    IReadOnlyList<Guid>? ClearedTopicIds = null,
    IReadOnlyList<Guid>? SkippedReaderKindTopicIds = null,
    IReadOnlyList<Guid>? UnknownTopicIds = null);

public record CreateTopicDto(string Topic);
public record UpdateTopicDto(string Topic);
public record MergeTopicDto(Guid TargetId);

/// <summary>Body of <c>PUT /api/topics/{id}/description</c>; empty or null clears it.</summary>
public record UpdateTopicDescriptionDto(string? Description);

/// <summary>
/// Body of <c>POST /api/topics/link</c> and <c>/unlink</c>: add or remove the
/// named topics on every listed note. A topic linked by name is created if new.
/// </summary>
public record TopicLinkRequestDto(IReadOnlyList<string> Topics, IReadOnlyList<Guid> NoteIds);

/// <summary>The notes a link or unlink changed, and every listed note as it now is.</summary>
public record TopicLinkResultDto(IReadOnlyList<Guid> ChangedNoteIds, IReadOnlyList<NoteSearchHitDto> Notes);

/// <summary>
/// Where a topic is used in writing (issue #1162), worked out at read time:
/// writings that cite a note carrying the topic. Topics are never stored on
/// a writing. <paramref name="Writings"/> holds the newest first, at most the
/// requested number; <paramref name="Total"/> counts them all.
/// <paramref name="NoteCitations"/> says, for each of the topic's notes that
/// any writing cites, how many writings cite it.
/// </summary>
public record TopicWritingUsageDto(
    int Total,
    List<TopicWritingDto> Writings,
    List<NoteCitationCountDto> NoteCitations);

public record TopicWritingDto(Guid Id, string Name, DateTime UpdatedAt);

/// <summary>
/// How many writings cite one of the topic's notes, and which, newest edited
/// first, so the note's "Cited in N writings" can list them.
/// </summary>
public record NoteCitationCountDto(Guid NoteId, int Writings, List<Guid>? WritingIds = null);
