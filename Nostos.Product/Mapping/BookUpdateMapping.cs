using Nostos.Backend.Data.Models;
using Nostos.Backend.Services.Library;
using Nostos.Shared.Dtos;

namespace Nostos.Backend.Mapping;

/// <summary>
/// The single implementation of a book update's field mapping (issue #1612).
///
/// Two write entry points exist — the library command
/// (<see cref="LibraryUpdateBookRequest"/>, used by REST, Ask Nostos and the UI)
/// and the legacy REST patch shape (<see cref="UpdateBookDto"/>) — and they must
/// never disagree about what an update means. There is one field mapping, here;
/// both project onto it and call it.
///
/// What it deliberately does NOT do:
/// <list type="bullet">
/// <item>Collection membership. <c>BookCollections</c> is the only record of it
/// and resolving a set needs the database, so the library service owns that
/// write. The collection fields on <see cref="UpdateBookDto"/> are ignored here
/// and translated by the service.</item>
/// <item>Validation. Blank titles, an ISBN on an audiobook and duplicate
/// identifiers are rejected by the service before it calls this.</item>
/// </list>
///
/// The rules it does keep, because they are easy to break:
/// title/author and every metadata field are null-preserving and cleared by an
/// empty string; rating, favourite and review are the BOOK's and go on its work,
/// while <c>EditionRating</c>/<c>EditionReview</c> are this edition's own
/// exceptions; finishing sets the moment, 100% and (only when there is none) the
/// last-read time, and unfinishing clears the moment only; an identifier is
/// cleared by an empty string; and a changed paper page count recomputes what
/// the stored page means.
/// </summary>
public static class BookUpdateMapping
{
    /// <summary>
    /// The field patch carried by a library update. Receipt identity
    /// (client / idempotency key), the target book and collection membership
    /// stay outside the patch: they are the command's, not the fields'.
    /// </summary>
    public static UpdateBookDto ToPatch(this LibraryUpdateBookRequest request) =>
        new(
            Title: request.Title,
            Subtitle: request.Subtitle,
            Author: request.Author,
            Editor: request.Editor,
            Translator: request.Translator,
            Narrator: request.Narrator,
            Description: request.Description,
            Isbn: request.Isbn,
            Asin: request.Asin,
            Duration: request.Duration,
            Publisher: request.Publisher,
            PlaceOfPublication: request.PlaceOfPublication,
            PublishedDate: request.PublishedDate,
            Edition: request.Edition,
            PageCount: request.PageCount,
            Language: request.Language,
            Categories: request.Categories,
            Series: request.Series,
            VolumeNumber: request.VolumeNumber,
            Rating: request.Rating,
            IsFavorite: request.IsFavorite,
            PersonalReview: request.PersonalReview,
            FinishedAt: request.FinishedAt,
            IsFinished: request.IsFinished,
            EditionRating: request.EditionRating,
            EditionReview: request.EditionReview,
            FirstPublished: request.FirstPublished,
            EditionDescription: request.EditionDescription,
            EditionSubtitle: request.EditionSubtitle);

    /// <summary>
    /// Apply <paramref name="patch"/> to <paramref name="model"/>.
    /// <paramref name="now"/> dates a finish and a page-count-driven finish, so
    /// a caller can keep one clock for the whole command.
    /// </summary>
    /// <exception cref="InvalidOperationException">
    /// The model was loaded without its work. The book's rating, favourite and
    /// review live there, so silently skipping them would drop what the caller
    /// asked to write.
    /// </exception>
    public static void Apply(
        BookModel model,
        UpdateBookDto patch,
        DateTime now,
        IReadOnlyList<BookModel>? editions = null)
    {
        // The context auto-includes Work; anything that builds a model by hand
        // must set it. Fail loudly rather than silently discarding the values.
        var work = model.Work ?? throw new InvalidOperationException(
            $"Book {model.Id} was updated without its Work loaded. The book's rating, favourite and review live on the work.");

        var allEditions = WorkDetails.AllEditions(model, editions);
        var resolved = WorkDetails.Resolve(work, allEditions);

        // 1. The book's identity lives on the work. Write it only when the
        //    incoming value differs from what the book currently resolves to:
        //    a whole-DTO client sends resolved fallbacks back unchanged, and
        //    that must neither copy a fallback onto the work nor rewrite an
        //    edition's own value.
        if (patch.Title is not null
            && !string.Equals(patch.Title, resolved.Title, StringComparison.Ordinal))
        {
            work.Title = patch.Title;
            // Search, OPDS and Kobo read Book.Title, so every edition that
            // still carries the old book title follows the rename (ordinal
            // compare after trim). An edition with its own title keeps it.
            foreach (var edition in allEditions)
            {
                if (SameAfterTrim(edition.Title, resolved.Title))
                    edition.Title = patch.Title;
            }
        }

        if (patch.Author is not null)
        {
            var author = NullIfEmpty(patch.Author);
            if (!string.Equals(author, resolved.Author, StringComparison.Ordinal))
            {
                work.Author = author;
                foreach (var edition in allEditions)
                {
                    if (SameAfterTrim(edition.Author, resolved.Author))
                        edition.Author = author;
                }
            }
        }

        // 2. The book's descriptive details live on the work (#1922). As with
        //    title/author, only write a work field when the incoming value
        //    differs from the currently resolved value, so sending the resolved
        //    values unchanged does not copy a source-edition fallback onto the
        //    work. An empty string clears the book's value; the fallback copies
        //    on the editions are cleared with it so the source edition cannot
        //    resurrect the old value. Edition-only fields stay on the edition.
        ApplyWorkDetail(patch.Subtitle, resolved.Subtitle,
            value => work.Subtitle = value,
            edition => edition.Metadata.Subtitle,
            (edition, value) => edition.Metadata.Subtitle = value,
            allEditions);
        ApplyWorkDetail(patch.Description, resolved.Description,
            value => work.Description = value,
            edition => edition.Metadata.Description,
            (edition, value) => edition.Metadata.Description = value,
            allEditions);
        ApplyWorkDetail(patch.Categories, resolved.Categories,
            value => work.Categories = value,
            edition => edition.Metadata.Categories,
            (edition, value) => edition.Metadata.Categories = value,
            allEditions);
        ApplyWorkDetail(patch.Series, resolved.Series,
            value => work.Series = value,
            edition => edition.Metadata.Series,
            (edition, value) => edition.Metadata.Series = value,
            allEditions);
        ApplyWorkDetail(patch.VolumeNumber, resolved.VolumeNumber,
            value => work.VolumeNumber = value,
            edition => edition.Metadata.VolumeNumber,
            (edition, value) => edition.Metadata.VolumeNumber = value,
            allEditions);
        if (patch.FirstPublished is not null)
            work.FirstPublished = NullIfEmpty(patch.FirstPublished);

        // 3. Edition-owned metadata (owned type) — empty string clears the field.
        if (patch.Editor is not null)
            model.Metadata.Editor = NullIfEmpty(patch.Editor);
        if (patch.Translator is not null)
            model.Metadata.Translator = NullIfEmpty(patch.Translator);
        if (patch.Publisher is not null)
            model.Metadata.Publisher = NullIfEmpty(patch.Publisher);
        if (patch.PlaceOfPublication is not null)
            model.Metadata.PlaceOfPublication = NullIfEmpty(patch.PlaceOfPublication);
        if (patch.PublishedDate is not null)
            model.Metadata.PublishedDate = NullIfEmpty(patch.PublishedDate);
        if (patch.Edition is not null)
            model.Metadata.Edition = NullIfEmpty(patch.Edition);
        if (patch.Language is not null)
            model.Metadata.Language = NullIfEmpty(patch.Language);

        // Appended edition exceptions (#1922): write THIS edition's own blurb
        // and subtitle. A missing (null) appended field means "unchanged", so
        // an older client that does not send them never wipes what the edition
        // already has. An empty string clears the edition's own value.
        //
        // When the book has no value of its own, it shows the source edition's.
        // Writing that edition's own value must not silently change the book,
        // so the book's current value is kept on the work first.
        if (patch.EditionDescription is not null)
        {
            var own = NullIfEmpty(patch.EditionDescription);
            KeepBookValue(work.Description, resolved.Description, own, model.Metadata.Description,
                value => work.Description = value);
            model.Metadata.Description = own;
        }
        if (patch.EditionSubtitle is not null)
        {
            var own = NullIfEmpty(patch.EditionSubtitle);
            KeepBookValue(work.Subtitle, resolved.Subtitle, own, model.Metadata.Subtitle,
                value => work.Subtitle = value);
            model.Metadata.Subtitle = own;
        }

        // 4. The book's values (rating, favourite, review) are the work's,
        //    shared by every edition; the edition's own rating and review are
        //    exceptions on the edition (0 / empty clears).
        if (patch.Rating.HasValue)
            work.Rating = Math.Clamp(patch.Rating.Value, 0, 5);
        if (patch.IsFavorite.HasValue)
            work.IsFavorite = patch.IsFavorite.Value;
        if (patch.PersonalReview is not null)
            work.PersonalReview = NullIfEmpty(patch.PersonalReview);
        if (patch.EditionRating.HasValue)
            model.Progress.Rating = Math.Clamp(patch.EditionRating.Value, 0, 5);
        if (patch.EditionReview is not null)
            model.Progress.PersonalReview = NullIfEmpty(patch.EditionReview);

        // 5. Finished status. An explicit moment wins; otherwise IsFinished
        //    finishes now (100%, and Last read only if it never moved) or clears
        //    the moment. Unfinishing leaves the percentage alone.
        if (patch.FinishedAt is not null)
        {
            model.Progress.FinishedAt = patch.FinishedAt;
        }
        else if (patch.IsFinished.HasValue)
        {
            if (patch.IsFinished.Value)
            {
                model.Progress.FinishedAt ??= now;
                if (model.Progress.ProgressPercent != 100)
                    ProgressSafetyNet.ApplyUpdate(model.Progress, model.Progress.LastLocation, 100, now);
                model.Progress.LastReadAt ??= model.Progress.FinishedAt;
            }
            else
            {
                model.Progress.FinishedAt = null;
            }
        }

        // 6. Subtype fields. Identifiers are cleared by an empty string; a
        //    changed paper page count changes what its stored page means.
        switch (model)
        {
            case PhysicalBookModel p:
                if (patch.Isbn is not null)
                    p.Isbn = NullIfEmpty(patch.Isbn);
                if (patch.PageCount.HasValue && patch.PageCount != p.PageCount)
                {
                    p.PageCount = patch.PageCount;
                    PaperPageProgress.RecomputeAfterPageCountChange(p, now);
                }
                break;
            case EBookModel e:
                if (patch.Isbn is not null)
                    e.Isbn = NullIfEmpty(patch.Isbn);
                if (patch.PageCount.HasValue)
                    e.PageCount = patch.PageCount;
                break;
            case AudioBookModel a:
                if (patch.Asin is not null)
                    a.Asin = NullIfEmpty(patch.Asin);
                if (patch.Duration is not null)
                    a.Duration = NullIfEmpty(patch.Duration);
                if (patch.Narrator is not null)
                    a.Narrator = NullIfEmpty(patch.Narrator);
                break;
        }
    }

    /// <summary>
    /// Writes one book-level detail. Null leaves it alone. A value equal to
    /// what the book already resolves to is not written: whole-DTO clients send
    /// resolved fallbacks back and that must not turn a source edition's value
    /// into the work's own. A new value (or an empty string, which clears)
    /// writes the work, and every edition whose own value was the old book
    /// value follows it, the same rule a rename uses: those copies were the
    /// book's value, not the edition's, so they must neither resurface as
    /// "About this edition" nor bring the old value back as a fallback. An
    /// edition with a different value of its own (an audiobook's blurb) keeps it.
    /// </summary>
    private static void ApplyWorkDetail(
        string? incoming,
        string? resolved,
        Action<string?> setWork,
        Func<BookModel, string?> getEdition,
        Action<BookModel, string?> setEdition,
        IReadOnlyList<BookModel> editions)
    {
        if (incoming is null)
            return;

        var value = NullIfEmpty(incoming);
        if (string.Equals(value, resolved, StringComparison.Ordinal))
            return;

        setWork(value);
        foreach (var edition in editions)
        {
            var own = getEdition(edition);
            if (own is not null && SameAfterTrim(own, resolved))
                setEdition(edition, value);
        }
    }

    /// <summary>
    /// Pins the book's resolved value onto the work before an edition's own
    /// value changes, when the book had none of its own and the value it shows
    /// is the one about to change (the edition is the source).
    /// </summary>
    private static void KeepBookValue(
        string? workValue,
        string? resolved,
        string? newEditionValue,
        string? oldEditionValue,
        Action<string?> setWork)
    {
        if (!string.IsNullOrWhiteSpace(workValue) || string.IsNullOrWhiteSpace(resolved))
            return;
        if (SameAfterTrim(oldEditionValue, resolved) && !SameAfterTrim(newEditionValue, resolved))
            setWork(resolved);
    }

    private static bool SameAfterTrim(string? left, string? right) =>
        string.Equals(left?.Trim(), right?.Trim(), StringComparison.Ordinal);

    // Helper: treats empty string as null (allows clearing optional fields).
    private static string? NullIfEmpty(string? value) =>
        value is not null ? (string.IsNullOrEmpty(value) ? null : value) : null;
}
