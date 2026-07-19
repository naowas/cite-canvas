# Atlas RAG chatbot

Atlas is a document-grounded chatbot built with Node.js, Express, OpenAI, PostgreSQL, and pgvector. It ingests large PDFs in the background, searches page-aware chunks by semantic similarity, streams answers, and shows the exact source pages used.

## What changed from the tutorial

- OpenAI is used for both embeddings and answer generation.
- The current Responses API streams answer text to the browser.
- Embeddings are batched in groups of 64 for practical large-PDF ingestion.
- Documents, ingestion progress, errors, pages, and chunks are modeled separately.
- SHA-256 duplicate detection prevents accidental double-indexing.
- Answers contain numbered page citations and expandable source excerpts.
- The UI includes PDF upload, knowledge management, responsive chat, and system status.
- Conversations and cited answers are persisted in PostgreSQL and can be reopened from Chat history.
- The Activity drawer monitors chat and embedding tokens, cached/reasoning tokens, latency, models, and privacy-safe application logs.

## Local setup

The Lerd site and pgvector service are already configured. Add your OpenAI API key to `.env`:

```dotenv
OPENAI_API_KEY=your_key_here
```

Then restart the site:

```bash
lerd restart nodejs-rag-chatbot
```

Open [http://nodejs-rag-chatbot.test](http://nodejs-rag-chatbot.test).

The application uses the internal Lerd service connection:

```dotenv
DB_HOST=lerd-postgres-pgvector
DB_PORT=5432
DB_DATABASE=lerd
DB_USERNAME=postgres
DB_PASSWORD=lerd
```

For host-side database clients, use `postgresql://postgres:lerd@127.0.0.1:5433/lerd`.

## Updating knowledge

Upload a revised PDF from the left sidebar. Atlas keeps the existing ready document available while the new file is indexed. When the revision is ready, remove the older source using its delete button. Exact duplicate files are recognized and will not be indexed twice.

Scanned PDFs have no text layer and require OCR before upload. A 450+ page text PDF is supported; indexing time depends mainly on OpenAI rate limits and document density.

## Configuration

Useful `.env` settings:

| Variable | Default | Purpose |
| --- | --- | --- |
| `OPENAI_CHAT_MODEL` | `gpt-5.4-mini` | Answer-generation model |
| `OPENAI_EMBEDDING_MODEL` | `text-embedding-3-small` | 1,536-dimension embedding model |
| `MAX_UPLOAD_MB` | `100` | PDF upload limit |
| `CHUNK_SIZE` | `1600` | Approximate characters per chunk |
| `CHUNK_OVERLAP` | `240` | Characters retained between adjacent chunks |
| `RETRIEVAL_LIMIT` | `8` | Maximum excerpts supplied to the model |
| `MIN_SIMILARITY` | `0.25` | Minimum cosine-similarity threshold |

Changing the embedding model to one with a different vector size requires a schema migration and complete re-index of all documents.

## Verification

```bash
npm test
curl http://nodejs-rag-chatbot.test/api/health
```
