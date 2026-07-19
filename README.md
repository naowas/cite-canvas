# SourceLens

SourceLens is a multimodal, citation-grounded PDF knowledge assistant. It searches document text, diagrams, screenshots, charts, and scanned pages; streams answers in a responsive chat interface; and keeps the original page evidence visible beside every answer.

The name reflects the product’s purpose: **Source** for grounded, traceable evidence and **Lens** for understanding both written and visual document content.

## Features

- Upload and index large PDF documents in the background.
- Extract page-aware text and split it into overlapping semantic chunks.
- Detect embedded images, scanned pages, diagrams, charts, and visual cues.
- Render relevant PDF pages and analyze them with a vision-capable OpenAI model.
- Search text and vision descriptions with PostgreSQL and pgvector.
- Stream grounded answers with numbered page citations.
- Display cited page images inline with an expandable document viewer.
- Preserve conversation history, citations, usage metrics, and application events.
- Detect exact duplicate PDFs and support visual upgrades of older text-only indexes.
- Provide responsive source management, chat history, and observability views.

## How it works

```text
PDF upload
   ├── text extraction → page chunks → embeddings
   └── visual page detection → PNG rendering → vision descriptions → embeddings
                                ↓
                         PostgreSQL + pgvector
                                ↓
Question → contextual retrieval → relevant text and page images → streamed answer
```

SourceLens sends only retrieved page images to the answer model instead of attaching an entire PDF to every request. This keeps answers focused and controls multimodal token usage.

## Technology

- Node.js 22 and Express 5
- OpenAI Responses and Embeddings APIs
- PostgreSQL with the pgvector extension
- `pdf-parse` for PDF text, image discovery, and page rendering
- Tailwind CSS 4 with a local CLI build
- Server-sent events for streamed chat responses

## Requirements

Before installing SourceLens, have the following available:

- Node.js 22 or newer
- npm
- PostgreSQL with pgvector installed
- An OpenAI API key
- A vision-capable chat model and a 1,536-dimension embedding model

Podman and Lerd are optional; the repository includes configuration for the existing Lerd development environment.

## Standard installation

### 1. Get the project

```bash
git clone <repository-url> sourcelens
cd sourcelens
npm install
```

### 2. Create the environment file

```bash
cp .env.example .env
```

Set at least the OpenAI key and PostgreSQL connection:

```dotenv
OPENAI_API_KEY=your_openai_api_key

DB_HOST=127.0.0.1
DB_PORT=5432
DB_DATABASE=sourcelens
DB_USERNAME=postgres
DB_PASSWORD=your_password
```

The configured PostgreSQL user must be able to create or access the `vector` extension. SourceLens creates its tables, indexes, and extension during application startup.

Alternatively, provide one connection string:

```dotenv
DATABASE_URL=postgresql://postgres:password@127.0.0.1:5432/sourcelens
```

### 3. Build the interface

```bash
npm run build
```

This compiles [src/styles.css](src/styles.css) into the production asset at `public/styles.css`.

### 4. Start SourceLens

```bash
npm start
```

Open [http://localhost:3000](http://localhost:3000).

## Lerd installation

This repository already includes `Containerfile.lerd` and `.lerd.yaml` for a custom Node.js container.

1. Install or start a PostgreSQL service with pgvector in Lerd.
2. Copy `.env.example` to `.env` and add `OPENAI_API_KEY`.
3. Use the internal Lerd PostgreSQL hostname in `.env`:

```dotenv
DB_HOST=lerd-postgres-pgvector
DB_PORT=5432
DB_DATABASE=lerd
DB_USERNAME=postgres
DB_PASSWORD=lerd
```

4. Install dependencies and build the CSS:

```bash
npm install
npm run build
```

5. Link and start the site:

```bash
lerd link
lerd restart nodejs-rag-chatbot
```

Open [http://sourcelens.test](http://sourcelens.test). The former `nodejs-rag-chatbot.test` domain remains available as a compatibility alias in this checkout.

For a host-side PostgreSQL client in the current Lerd setup, use:

```text
postgresql://postgres:lerd@127.0.0.1:5433/lerd
```

## Development

Build CSS once and run Node with file watching:

```bash
npm run dev
```

For continuous Tailwind compilation, run this in a second terminal:

```bash
npm run watch:css
```

Available scripts:

| Command | Purpose |
| --- | --- |
| `npm start` | Start the application |
| `npm run dev` | Build CSS, then start Node in watch mode |
| `npm run build` | Build the minified Tailwind stylesheet |
| `npm run watch:css` | Rebuild Tailwind styles when files change |
| `npm test` | Run the Node test suite |

## Usage guide

### Add knowledge

1. Open the **Sources** tab.
2. Drop a PDF into the upload area or choose it from disk.
3. Wait until its status changes from processing to ready.
4. Review its page, section, and visual counts.

Indexing time depends on PDF length, visual-page count, OpenAI rate limits, and model latency. SourceLens keeps newly uploaded revisions separate, so an older ready document remains searchable until you remove it.

### Ask questions

Enter a question in the composer. SourceLens retrieves relevant text and visual descriptions, supplies the strongest page images to the answer model, and streams a response with numbered citations.

Useful question styles include:

- “How should this GPS device be wired on a motorcycle?”
- “Show the wiring diagram and explain each connection.”
- “Summarize the procedure on pages related to installation.”
- “What warnings or requirements are shown in the screenshots?”

Short visual follow-ups such as “show image” reuse the preceding answer’s visual sources, preventing an unrelated semantic search.

### Inspect evidence

- Retrieved visuals appear directly under the assistant response.
- Select an image card to open the large document viewer.
- Use citation chips to inspect the page associated with an individual claim.
- Press Escape or select outside the viewer to close it.

### Manage documents and conversations

- Remove a PDF from the Sources tab to delete its chunks and rendered page images.
- Open the Chats tab to revisit or delete conversation history.
- Upload a revised PDF, wait for it to become ready, then remove the previous revision.
- Re-upload a failed document to retry ingestion.

### Monitor usage

Open **Activity** to review request counts, input/output tokens, cached tokens, model usage, latency, and application events. Vision analysis is recorded separately from chat and embedding usage.

## Configuration

### Models and retrieval

| Variable | Default | Purpose |
| --- | --- | --- |
| `OPENAI_API_KEY` | — | Required OpenAI API credential |
| `OPENAI_CHAT_MODEL` | `gpt-5.4-mini` | Chat and PDF-page vision model |
| `OPENAI_EMBEDDING_MODEL` | `text-embedding-3-small` | 1,536-dimension embedding model |
| `CHUNK_SIZE` | `1600` | Approximate characters per text chunk |
| `CHUNK_OVERLAP` | `240` | Characters retained between adjacent chunks |
| `RETRIEVAL_LIMIT` | `8` | Maximum sources supplied per answer |
| `MIN_SIMILARITY` | `0.25` | Minimum cosine-similarity threshold |
| `MAX_ANSWER_IMAGES` | `3` | Maximum retrieved page images sent per answer |

### PDF and visual indexing

| Variable | Default | Purpose |
| --- | --- | --- |
| `MAX_UPLOAD_MB` | `100` | Maximum uploaded PDF size |
| `PDF_IMAGE_MODE` | `auto` | `off`, `auto`, or `all` visual-page selection |
| `PDF_IMAGE_WIDTH` | `1400` | Rendered page-image width |
| `PDF_IMAGE_THRESHOLD` | `100` | Ignore smaller embedded images during discovery |
| `PDF_SCANNED_TEXT_THRESHOLD` | `80` | Treat pages below this text length as scan-like |
| `PDF_MAX_IMAGE_PAGES` | `100` | Maximum visual pages per PDF; `0` means unlimited |
| `OPENAI_IMAGE_DETAIL` | `high` | `low`, `high`, or `auto` vision detail |

Use `PDF_IMAGE_MODE=auto` for normal operation. Use `all` with `PDF_MAX_IMAGE_PAGES=0` when every PDF page must receive vision analysis and the additional cost is acceptable.

Changing to an embedding model with a different vector dimension requires a database schema migration and full document re-index.

## Data and deletion

- PostgreSQL stores documents, chunks, embeddings, image metadata, conversations, usage, and logs.
- Rendered PDF pages are stored in `data/rag-images/`.
- Temporary uploaded PDFs are deleted after ingestion.
- Deleting a document removes its database records and rendered image directory.
- `.env` and rendered images are excluded from Git.

For production, place `data/rag-images/` on persistent storage and protect the application with authentication before exposing it publicly.

## Verification

Run the full local verification sequence:

```bash
npm run build
npm test
curl http://localhost:3000/api/health
```

Expected health response:

```json
{"ok":true,"openaiConfigured":true}
```

For the configured Lerd site:

```bash
curl http://sourcelens.test/api/health
```

## Troubleshooting

### `OPENAI_API_KEY is not configured`

Add the key to `.env` and restart SourceLens.

### PostgreSQL cannot find `vector`

Use a PostgreSQL installation that includes pgvector and ensure the configured user can run `CREATE EXTENSION vector`.

### A PDF contains no searchable content

Keep `PDF_IMAGE_MODE=auto` or `all`. SourceLens renders scan-like pages and uses vision analysis to create searchable descriptions and OCR text.

### `invalid byte sequence for encoding "UTF8": 0x00`

Current builds normalize PDF and vision text before database insertion. Restart the updated application and upload the failed PDF again.

### Images do not appear in an answer

Confirm the document reports at least one visual, then ask a visual-specific question. Existing citations with an `imageUrl` display automatically in the inline evidence gallery.

### Duplicate upload is skipped

Exact duplicates are intentionally ignored after successful indexing. Failed documents and older text-only records are automatically eligible for re-indexing when uploaded again.

## Security notes

- Never commit `.env` or expose the OpenAI key in browser code.
- Validate authentication and authorization before deploying beyond a trusted environment.
- Review cited pages before making safety-critical, legal, medical, financial, or hardware decisions.
- Configure backups for PostgreSQL and persistent rendered-image storage.

## License

ISC
