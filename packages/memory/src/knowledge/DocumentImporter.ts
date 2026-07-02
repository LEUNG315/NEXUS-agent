import { readFileSync } from 'fs';
import { basename } from 'path';

export interface ImportedDocument {
  title: string;
  fileName: string;
  fileType: 'txt' | 'md' | 'pdf' | 'docx';
  content: string;
}

/**
 * Parses .txt, .md, .pdf, and .docx files for knowledge base import.
 *
 * Heavy dependencies (pdf-parse for PDF, mammoth for DOCX) are loaded
 * dynamically so they are only required when a file of that type is processed.
 */
export class DocumentImporter {
  async importFile(filePath: string): Promise<ImportedDocument> {
    const ext = filePath.split('.').pop()?.toLowerCase();
    const fileName = basename(filePath);

    switch (ext) {
      case 'md': {
        const raw = readFileSync(filePath, 'utf-8');
        const { title, content } = this.parseMarkdown(raw, fileName);
        return { title, fileName, fileType: 'md', content };
      }

      case 'txt': {
        const raw = readFileSync(filePath, 'utf-8');
        const title = fileName.replace(/\.txt$/i, '');
        return { title, fileName, fileType: 'txt', content: raw.trim() };
      }

      case 'pdf': {
        const content = await this.parsePdf(filePath);
        const title = fileName.replace(/\.pdf$/i, '');
        return { title, fileName, fileType: 'pdf', content };
      }

      case 'docx': {
        const content = await this.parseDocx(filePath);
        const title = fileName.replace(/\.docx$/i, '');
        return { title, fileName, fileType: 'docx', content };
      }

      default:
        throw new Error(
          `Unsupported file type: .${ext}. Supported types: .txt, .md, .pdf, .docx`,
        );
    }
  }

  private parseMarkdown(
    raw: string,
    fileName: string,
  ): { title: string; content: string } {
    let content = raw;
    let title = fileName.replace(/\.md$/i, '');

    // Strip YAML frontmatter if present (between --- delimiters)
    const frontmatterMatch = content.match(/^---\n([\s\S]*?)\n---\n?/);
    if (frontmatterMatch) {
      const fm = frontmatterMatch[1];
      content = content.slice(frontmatterMatch[0].length);

      // Extract title from frontmatter if present
      const titleMatch = fm.match(/^title:\s*(.+)$/m);
      if (titleMatch) {
        title = titleMatch[1].trim().replace(/^["']|["']$/g, '');
      }
    }

    // Strip leading `# Title` heading if it matches and we don't have a better title
    const headingMatch = content.match(/^#\s+(.+)/m);
    if (headingMatch && title === fileName.replace(/\.md$/i, '')) {
      title = headingMatch[1].trim();
    }

    return { title, content: content.trim() };
  }

  private async parsePdf(filePath: string): Promise<string> {
    let pdfParse: (buffer: Buffer) => Promise<{ text: string }>;
    try {
      const mod = await import('pdf-parse');
      pdfParse = (mod as any).default ?? mod;
    } catch {
      throw new Error(
        'pdf-parse is not installed. Install it with: npm install pdf-parse',
      );
    }

    const buffer = readFileSync(filePath);
    const data = await pdfParse(buffer);
    return data.text.trim();
  }

  private async parseDocx(filePath: string): Promise<string> {
    let mammoth: { extractRawText: (options: { buffer: Buffer }) => Promise<{ value: string }> };
    try {
      const mod = await import('mammoth');
      mammoth = mod.default ?? mod;
    } catch {
      throw new Error(
        'mammoth is not installed. Install it with: npm install mammoth',
      );
    }

    const buffer = readFileSync(filePath);
    const result = await mammoth.extractRawText({ buffer });
    return result.value.trim();
  }
}
