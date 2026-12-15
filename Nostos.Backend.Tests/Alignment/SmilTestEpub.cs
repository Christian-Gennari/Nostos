using System.IO.Compression;
using System.Text;

namespace Nostos.Backend.Tests.Alignment;

internal static class SmilTestEpub
{
    public const string ChapterOneText = "Call me Ishmael. Some years ago I sailed the quiet sea.";
    public const string ChapterTwoText = "It is a way I have of driving off the spleen.";

    public const string ValidSmil = """
        <?xml version="1.0" encoding="UTF-8"?>
        <smil xmlns="http://www.w3.org/ns/SMIL" xmlns:epub="http://www.idpf.org/2007/ops" version="3.0">
          <body>
            <seq>
              <par>
                <text src="chapter.xhtml#p1"/>
                <audio src="audio/chapter.mp3" clipBegin="0:00:01.000" clipEnd="3.5s"/>
              </par>
              <par>
                <text src="chapter.xhtml#p2"/>
                <audio src="audio/chapter.mp3" clipBegin="01:02.500" clipEnd="65s"/>
              </par>
              <par>
                <text src="chapter.xhtml#inline"/>
                <audio src="audio/chapter.mp3" clipBegin="66s" clipEnd="70000ms"/>
              </par>
            </seq>
          </body>
        </smil>
        """;

    public const string MalformedClockSmil = """
        <?xml version="1.0" encoding="UTF-8"?>
        <smil xmlns="http://www.w3.org/ns/SMIL" version="3.0">
          <body>
            <seq>
              <par>
                <text src="chapter.xhtml#p1"/>
                <audio src="audio/chapter.mp3" clipBegin="not-a-clock" clipEnd="5s"/>
              </par>
            </seq>
          </body>
        </smil>
        """;

    public const string BrokenXmlSmil = """
        <smil><body><seq><par>
          <text src="chapter.xhtml#p1"/>
          <audio src="audio/chapter.mp3" clipBegin="1s"
        """;

    private const string Container = """
        <?xml version="1.0" encoding="UTF-8"?>
        <container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
          <rootfiles><rootfile full-path="OEBPS/package.opf" media-type="application/oebps-package+xml"/></rootfiles>
        </container>
        """;

    private const string Package = """
        <?xml version="1.0" encoding="UTF-8"?>
        <package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
          <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
            <dc:identifier id="id">urn:uuid:00000000-0000-0000-0000-000000001845</dc:identifier>
            <dc:title>SMIL Test Book</dc:title><dc:language>en</dc:language>
          </metadata>
          <manifest>
            <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml" media-overlay="overlay"/>
            <item id="second" href="second.xhtml" media-type="application/xhtml+xml"/>
            <item id="overlay" href="chapter.smil" media-type="application/smil+xml"/>
          </manifest>
          <spine>
            <itemref idref="chapter"/>
            <itemref idref="second"/>
          </spine>
        </package>
        """;

    private const string Chapter = """
        <?xml version="1.0" encoding="UTF-8"?>
        <html xmlns="http://www.w3.org/1999/xhtml">
          <head><title>Chapter One</title></head>
          <body>
            <p id="p1">Call me Ishmael. Some years ago I sailed the quiet sea.</p>
            <p id="p2">First <span id="inline">inner words</span> tail.</p>
          </body>
        </html>
        """;

    private const string SecondChapter = """
        <?xml version="1.0" encoding="UTF-8"?>
        <html xmlns="http://www.w3.org/1999/xhtml">
          <head><title>Chapter Two</title></head>
          <body>
            <p id="p2">It is a way I have of driving off the spleen.</p>
          </body>
        </html>
        """;

    public static byte[] Create(string? smil = null, bool includeOverlayReference = true)
    {
        var package = includeOverlayReference
            ? Package
            : Package.Replace(" media-overlay=\"overlay\"", string.Empty, StringComparison.Ordinal);
        using var output = new MemoryStream();
        using (var archive = new ZipArchive(output, ZipArchiveMode.Create, leaveOpen: true))
        {
            Add(archive, "mimetype", "application/epub+zip", CompressionLevel.NoCompression);
            Add(archive, "META-INF/container.xml", Container);
            Add(archive, "OEBPS/package.opf", package);
            Add(archive, "OEBPS/chapter.xhtml", Chapter);
            Add(archive, "OEBPS/second.xhtml", SecondChapter);
            Add(archive, "OEBPS/chapter.smil", smil ?? ValidSmil);
        }
        return output.ToArray();
    }

    private static void Add(ZipArchive archive, string name, string content, CompressionLevel level = CompressionLevel.Optimal)
    {
        using var writer = new StreamWriter(archive.CreateEntry(name, level).Open(), new UTF8Encoding(false));
        writer.Write(content);
    }
}
