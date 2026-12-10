CREATE TABLE kernel_index_pages (
  scope TEXT NOT NULL,
  from_block INTEGER NOT NULL,
  to_block INTEGER NOT NULL,
  block_hash TEXT NOT NULL,
  PRIMARY KEY (scope, from_block)
);
CREATE TABLE kernel_index_logs (
  scope TEXT NOT NULL,
  page_start INTEGER NOT NULL,
  block_number INTEGER NOT NULL,
  log_index INTEGER NOT NULL,
  raw_json TEXT NOT NULL,
  PRIMARY KEY (scope, page_start, block_number, log_index),
  FOREIGN KEY (scope, page_start) REFERENCES kernel_index_pages(scope, from_block) ON DELETE CASCADE
);
CREATE TABLE kernel_index_leases (
  scope TEXT PRIMARY KEY,
  lease TEXT NOT NULL,
  until_ms INTEGER NOT NULL
);
