using System.IO.Compression;

namespace Nostos.Backend.Tests.Support;

/// <summary>A small EPUB 3 with the given spine files and contents list, for tests that read chapters.</summary>
internal static class TestEpub
{
    /// <param name="files">Spine files in reading order: the name and the body's XHTML.</param>
    /// <param name="contents">The <c>li</c> items of the nav document's contents.</param>
    public static byte[] Build(IReadOnlyList<(string Name, string Body)> files, string contents)
    {
        using var epub = new MemoryStream();
        using (var zip = new ZipArchive(epub, ZipArchiveMode.Create, leaveOpen: true))
        {
            void Add(string path, string text)
            {
                using var writer = new StreamWriter(zip.CreateEntry(path).Open());
                writer.Write(text);
            }

            Add("META-INF/container.xml",
                "<container xmlns=\"urn:oasis:names:tc:opendocument:xmlns:container\"><rootfiles><rootfile full-path=\"OEBPS/content.opf\"/></rootfiles></container>");
            Add("OEBPS/content.opf",
                "<package xmlns=\"http://www.idpf.org/2007/opf\"><metadata/><manifest>"
                + "<item id=\"nav\" href=\"nav.xhtml\" properties=\"nav\" media-type=\"application/xhtml+xml\"/>"
                + string.Concat(files.Select((f, i) => $"<item id=\"s{i}\" href=\"{f.Name}\" media-type=\"application/xhtml+xml\"/>"))
                + "</manifest><spine>"
                + string.Concat(files.Select((_, i) => $"<itemref idref=\"s{i}\"/>"))
                + "</spine></package>");
            Add("OEBPS/nav.xhtml",
                "<html xmlns=\"http://www.w3.org/1999/xhtml\" xmlns:epub=\"http://www.idpf.org/2007/ops\"><body><nav epub:type=\"toc\"><ol>"
                + contents + "</ol></nav></body></html>");
            foreach (var (name, body) in files)
                Add($"OEBPS/{name}", $"<html xmlns=\"http://www.w3.org/1999/xhtml\"><head><title>t</title></head><body>{body}</body></html>");
        }

        return epub.ToArray();
    }
}
