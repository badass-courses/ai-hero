CREATE TABLE AI_BroadcastDraft (
  id VARBINARY(768) PRIMARY KEY,
  revision INT UNSIGNED NOT NULL DEFAULT 0,
  snapshot LONGTEXT,
  summary LONGTEXT,
  status VARCHAR(24),
  updatedAt BIGINT UNSIGNED,
  INDEX broadcastRecent (updatedAt, id),
  INDEX broadcastStatus (status, updatedAt, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE AI_BroadcastEvent (
  draft VARBINARY(768) NOT NULL,
  seq INT UNSIGNED NOT NULL,
  payload LONGTEXT NOT NULL,
  version INT UNSIGNED,
  author VARCHAR(255),
  writtenAt BIGINT UNSIGNED,
  subject LONGTEXT,
  PRIMARY KEY (draft, seq),
  UNIQUE KEY broadcastVersion (draft, version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE AI_BroadcastReceipt (
  draft VARBINARY(768) NOT NULL,
  commandId VARBINARY(1024) NOT NULL,
  payload LONGTEXT NOT NULL,
  intent VARCHAR(64),
  response LONGTEXT,
  PRIMARY KEY (draft, commandId)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE AI_BroadcastNotice (
  draft VARBINARY(768) NOT NULL,
  seq INT UNSIGNED NOT NULL,
  PRIMARY KEY (draft, seq)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
