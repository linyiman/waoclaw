/**
 * SqliteStore - SQLite 数据库存储层
 * 
 * 本模块提供基于 SQLite 的键值存储和业务数据表管理，包括：
 * - 键值存储（KV）：通用配置和用户偏好设置
 * - Cowork 会话和消息管理
 * - 用户记忆系统（从旧版 MEMORY.md 迁移）
 * - Agent 管理
 * - MCP 服务器配置
 * 
 * 数据库特性：
 * - WAL 模式（Write-Ahead Logging）：提高并发性能
 * - NORMAL 同步模式：在 WAL 下保证数据安全
 * - 8MB 缓存大小
 * - 自动检查点（每 ~4MB WAL 写入）
 */

import { app } from 'electron';
import { EventEmitter } from 'events';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { DB_FILENAME } from './appConstants';

/** 数据变更事件负载类型 */
type ChangePayload<T = unknown> = {
  key: string;
  newValue: T | undefined;
  oldValue: T | undefined;
};

/** 用户记忆迁移完成标记键 */
const USER_MEMORIES_MIGRATION_KEY = 'userMemories.migration.v1.completed';

/**
 * SqliteStore 类
 * 封装 SQLite 数据库操作，提供键值存储和业务数据表访问
 */
export class SqliteStore {
  /** SQLite 数据库实例 */
  private db: Database.Database;
  /** 数据库文件路径 */
  private dbPath: string;
  /** 事件发射器，用于数据变更通知 */
  private emitter = new EventEmitter();

  /**
   * 私有构造函数
   * @param db - SQLite 数据库实例
   * @param dbPath - 数据库文件路径
   */
  private constructor(db: Database.Database, dbPath: string) {
    this.db = db;
    this.dbPath = dbPath;
  }

  /**
   * 创建 SqliteStore 实例（工厂方法）
   * 配置数据库参数并初始化表结构
   * 
   * @param userDataPath - 用户数据目录路径（可选）
   * @returns SqliteStore 实例
   */
  static create(userDataPath?: string): SqliteStore {
    const basePath = userDataPath ?? app.getPath('userData');
    const dbPath = path.join(basePath, DB_FILENAME);

    const db = new Database(dbPath);

    // WAL 模式：跨连接持久化，永不回滚。NORMAL 同步在 WAL 下是安全的
    // （OS 崩溃无数据丢失；断电风险与 DELETE 模式相同）
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
    db.pragma('cache_size = -8000'); // 8 MB 缓存；负值表示 kibibytes
    db.pragma('wal_autocheckpoint = 1000'); // 每 ~4MB WAL 写入自动检查点

    const store = new SqliteStore(db, dbPath);
    store.initializeTables(basePath);
    return store;
  }

  /**
   * 初始化数据库表结构
   * 创建所有必需的表和索引，并执行数据迁移
   * 
   * @param basePath - 基础路径（用于迁移旧数据）
   */
  private initializeTables(basePath: string) {
    // ==================== 创建键值存储表 ====================
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS kv (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    // ==================== 创建 Cowork 相关表 ====================
    
    // 会话表：存储 Cowork 会话信息
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cowork_sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        claude_session_id TEXT,
        status TEXT NOT NULL DEFAULT 'idle',
        pinned INTEGER NOT NULL DEFAULT 0,
        cwd TEXT NOT NULL,
        system_prompt TEXT NOT NULL DEFAULT '',
        execution_mode TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    // 消息表：存储会话中的消息记录
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cowork_messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        type TEXT NOT NULL,
        content TEXT NOT NULL,
        metadata TEXT,
        created_at INTEGER NOT NULL,
        sequence INTEGER,
        FOREIGN KEY (session_id) REFERENCES cowork_sessions(id) ON DELETE CASCADE
      );
    `);

    // 消息会话索引
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_cowork_messages_session_id ON cowork_messages(session_id);
    `);

    // Cowork 配置表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cowork_config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    // ==================== 创建用户记忆表 ====================
    
    // 用户记忆表：存储从对话中提取的用户偏好和记忆
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS user_memories (
        id TEXT PRIMARY KEY,
        text TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        confidence REAL NOT NULL DEFAULT 0.75,
        is_explicit INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'created',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_used_at INTEGER
      );
    `);

    // 记忆来源表：记录记忆的出处（会话、消息等）
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS user_memory_sources (
        id TEXT PRIMARY KEY,
        memory_id TEXT NOT NULL,
        session_id TEXT,
        message_id TEXT,
        role TEXT NOT NULL DEFAULT 'system',
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (memory_id) REFERENCES user_memories(id) ON DELETE CASCADE
      );
    `);

    // 用户记忆索引
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_user_memories_status_updated_at
      ON user_memories(status, updated_at DESC);
    `);
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_user_memories_fingerprint
      ON user_memories(fingerprint);
    `);
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_user_memory_sources_session_id
      ON user_memory_sources(session_id, is_active);
    `);
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_user_memory_sources_memory_id
      ON user_memory_sources(memory_id, is_active);
    `);

    // ==================== 创建 Agent 表 ====================
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        system_prompt TEXT NOT NULL DEFAULT '',
        identity TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        icon TEXT NOT NULL DEFAULT '',
        skill_ids TEXT NOT NULL DEFAULT '[]',
        enabled INTEGER NOT NULL DEFAULT 1,
        is_default INTEGER NOT NULL DEFAULT 0,
        source TEXT NOT NULL DEFAULT 'custom',
        preset_id TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    // ==================== 创建 MCP 服务器表 ====================
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS mcp_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        transport_type TEXT NOT NULL DEFAULT 'stdio',
        config_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    // ==================== 数据迁移 ====================
    
    // 迁移 1: 为 cowork_sessions 添加缺失的列
    try {
      const columns = this.db.pragma('table_info(cowork_sessions)') as Array<{ name: string }>;
      const colNames = columns.map((c) => c.name);

      if (!colNames.includes('execution_mode')) {
        this.db.exec('ALTER TABLE cowork_sessions ADD COLUMN execution_mode TEXT;');
      }

      if (!colNames.includes('pinned')) {
        this.db.exec('ALTER TABLE cowork_sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;');
      }

      if (!colNames.includes('active_skill_ids')) {
        this.db.exec('ALTER TABLE cowork_sessions ADD COLUMN active_skill_ids TEXT;');
      }

      // 迁移 2: 为 cowork_messages 添加 sequence 列
      const msgColumns = this.db.pragma('table_info(cowork_messages)') as Array<{ name: string }>;
      const msgColNames = msgColumns.map(c => c.name);

      if (!msgColNames.includes('sequence')) {
        this.db.exec('ALTER TABLE cowork_messages ADD COLUMN sequence INTEGER');

        // 为现有消息分配序列号（按 created_at + ROWID 排序）
        this.db.exec(`
          WITH numbered AS (
            SELECT id, ROW_NUMBER() OVER (
              PARTITION BY session_id
              ORDER BY created_at ASC, ROWID ASC
            ) as seq
            FROM cowork_messages
          )
          UPDATE cowork_messages
          SET sequence = (SELECT seq FROM numbered WHERE numbered.id = cowork_messages.id)
        `);
      }
    } catch {
      // 列已存在或不需要迁移
    }

    // 迁移 3: 修复 pinned 字段为 NULL 的记录
    try {
      this.db.exec('UPDATE cowork_sessions SET pinned = 0 WHERE pinned IS NULL;');
    } catch {
      // 列可能还不存在
    }

    // 迁移 4: 为 cowork_sessions 添加 agent_id 列
    try {
      const sessionCols = this.db.pragma('table_info(cowork_sessions)') as Array<{ name: string }>;
      const sessionColNames = sessionCols.map(c => c.name);
      if (!sessionColNames.includes('agent_id')) {
        this.db.exec(
          "ALTER TABLE cowork_sessions ADD COLUMN agent_id TEXT NOT NULL DEFAULT 'main';",
        );
      }
    } catch {
      // 列已存在或不需要迁移
    }

    // 迁移 5: 确保默认 'main' Agent 存在
    try {
      const mainAgent = this.db.prepare("SELECT id FROM agents WHERE id = 'main'").get();
      if (!mainAgent) {
        const now = Date.now();
        // 从 cowork_config 读取现有的 systemPrompt 继承到 main agent
        let existingSystemPrompt = '';
        try {
          const spRow = this.db
            .prepare("SELECT value FROM cowork_config WHERE key = 'systemPrompt'")
            .get() as { value: string } | undefined;
          if (spRow?.value) {
            existingSystemPrompt = spRow.value;
          }
        } catch {
          // 没有现有的 systemPrompt
        }
        this.db
          .prepare(
            `
          INSERT INTO agents (id, name, description, system_prompt, identity, model, icon, skill_ids, enabled, is_default, source, preset_id, created_at, updated_at)
          VALUES ('main', 'main', '', ?, '', '', '', '[]', 1, 1, 'custom', '', ?, ?)
        `,
          )
          .run(existingSystemPrompt, now, now);
      }
    } catch (error) {
      console.warn('Failed to ensure main agent:', error);
    }

    // 迁移 6: 将 execution_mode 从 'container' 改为 'local'
    try {
      this.db.exec(
        `UPDATE cowork_sessions SET execution_mode = 'local' WHERE execution_mode = 'container';`,
      );
      this.db.exec(`
        UPDATE cowork_config
        SET value = 'local'
        WHERE key = 'executionMode' AND value = 'container';
      `);
    } catch (error) {
      console.warn('Failed to migrate cowork execution mode:', error);
    }

    // 迁移 7: 从旧版 MEMORY.md 文件迁移到 user_memories 表
    this.migrateLegacyMemoryFileToUserMemories();
    
    // 迁移 8: 从 electron-store 的 config.json 迁移数据
    this.migrateFromElectronStore(basePath);
  }

  /**
   * 监听键值变更事件
   * @param key - 要监听的键
   * @param callback - 变更回调函数（新值，旧值）
   * @returns 取消监听的函数
   */
  onDidChange<T = unknown>(
    key: string,
    callback: (newValue: T | undefined, oldValue: T | undefined) => void,
  ) {
    const handler = (payload: ChangePayload<T>) => {
      if (payload.key !== key) return;
      callback(payload.newValue, payload.oldValue);
    };
    this.emitter.on('change', handler);
    return () => this.emitter.off('change', handler);
  }

  /**
   * 获取键对应的值
   * @param key - 键名
   * @returns 解析后的值，如果键不存在或解析失败则返回 undefined
   */
  get<T = unknown>(key: string): T | undefined {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    if (!row) return undefined;
    try {
      return JSON.parse(row.value) as T;
    } catch (error) {
      console.warn(`Failed to parse store value for ${key}`, error);
      return undefined;
    }
  }

  /**
   * 设置键值对
   * 如果键已存在则更新，并触发变更事件
   * 
   * @param key - 键名
   * @param value - 要存储的值（会被 JSON 序列化）
   */
  set<T = unknown>(key: string, value: T): void {
    const oldValue = this.get<T>(key);
    const now = Date.now();
    this.db
      .prepare(
        `
      INSERT INTO kv (key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
    `,
      )
      .run(key, JSON.stringify(value), now);
    this.emitter.emit('change', { key, newValue: value, oldValue } as ChangePayload<T>);
  }

  /**
   * 删除键值对
   * @param key - 要删除的键名
   */
  delete(key: string): void {
    const oldValue = this.get(key);
    this.db.prepare('DELETE FROM kv WHERE key = ?').run(key);
    this.emitter.emit('change', { key, newValue: undefined, oldValue } as ChangePayload);
  }

  /**
   * 获取底层 SQLite 数据库实例
   * @returns Database 实例
   */
  getDatabase(): Database.Database {
    return this.db;
  }

  /**
   * 关闭数据库连接
   */
  close(): void {
    this.db.close();
  }

  // ==================== 旧版数据迁移方法 ====================

  /**
   * 尝试读取旧版 MEMORY.md 文件
   * 按顺序查找多个可能的位置
   * 
   * @returns 文件内容，如果未找到则返回空字符串
   */
  private tryReadLegacyMemoryText(): string {
    const candidates = [
      path.join(process.cwd(), 'MEMORY.md'),
      path.join(app.getAppPath(), 'MEMORY.md'),
      path.join(process.cwd(), 'memory.md'),
      path.join(app.getAppPath(), 'memory.md'),
    ];

    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return fs.readFileSync(candidate, 'utf8');
        }
      } catch {
        // 跳过无法读取的文件
      }
    }
    return '';
  }

  /**
   * 解析旧版 MEMORY.md 文件内容
   * 提取以 '-' 开头的条目，去除代码块和重复项
   * 
   * @param raw - 原始文件内容
   * @returns 解析后的记忆条目数组（最多 200 条）
   */
  private parseLegacyMemoryEntries(raw: string): string[] {
    const normalized = raw.replace(/```[\s\S]*?```/g, ' ');
    const lines = normalized.split(/\r?\n/);
    const entries: string[] = [];
    const seen = new Set<string>();

    for (const line of lines) {
      const match = line.trim().match(/^-+\s*(?:\[[^\]]+\]\s*)?(.+)$/);
      if (!match?.[1]) continue;
      const text = match[1].replace(/\s+/g, ' ').trim();
      if (!text || text.length < 6) continue;
      if (/^\(empty\)$/i.test(text)) continue;
      const key = text.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push(text.length > 360 ? `${text.slice(0, 359)}…` : text);
    }

    return entries.slice(0, 200);
  }

  /**
   * 生成文本内容的指纹（用于去重）
   * 将文本规范化后计算 SHA1 哈希
   * 
   * @param text - 原始文本
   * @returns SHA1 哈希值（十六进制字符串）
   */
  private memoryFingerprint(text: string): string {
    const normalized = text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return crypto.createHash('sha1').update(normalized).digest('hex');
  }

  /**
   * 将旧版 MEMORY.md 文件迁移到 user_memories 表
   * 使用指纹去重，避免重复导入
   */
  private migrateLegacyMemoryFileToUserMemories(): void {
    if (this.get<string>(USER_MEMORIES_MIGRATION_KEY) === '1') {
      return;
    }

    const content = this.tryReadLegacyMemoryText();
    if (!content.trim()) {
      this.set(USER_MEMORIES_MIGRATION_KEY, '1');
      return;
    }

    const entries = this.parseLegacyMemoryEntries(content);
    if (entries.length === 0) {
      this.set(USER_MEMORIES_MIGRATION_KEY, '1');
      return;
    }

    const now = Date.now();
    const insertMemory = this.db.prepare(`
      INSERT INTO user_memories (
        id, text, fingerprint, confidence, is_explicit, status, created_at, updated_at, last_used_at
      ) VALUES (?, ?, ?, ?, 1, 'created', ?, ?, NULL)
    `);
    const insertSource = this.db.prepare(`
      INSERT INTO user_memory_sources (id, memory_id, session_id, message_id, role, is_active, created_at)
      VALUES (?, ?, NULL, NULL, 'system', 1, ?)
    `);
    const checkExisting = this.db.prepare(
      `SELECT id FROM user_memories WHERE fingerprint = ? AND status != 'deleted' LIMIT 1`,
    );

    const migrate = this.db.transaction(() => {
      for (const text of entries) {
        const fingerprint = this.memoryFingerprint(text);
        if (checkExisting.get(fingerprint)) continue;

        const memoryId = crypto.randomUUID();
        insertMemory.run(memoryId, text, fingerprint, 0.9, now, now);
        insertSource.run(crypto.randomUUID(), memoryId, now);
      }
    });

    try {
      migrate();
    } catch (error) {
      console.warn('Failed to migrate legacy MEMORY.md entries:', error);
    }

    this.set(USER_MEMORIES_MIGRATION_KEY, '1');
  }

  /**
   * 从 electron-store 的 config.json 迁移数据到 kv 表
   * 仅在 kv 表为空时执行，避免覆盖现有数据
   * 
   * @param userDataPath - 用户数据目录路径
   */
  private migrateFromElectronStore(userDataPath: string) {
    const row = this.db.prepare('SELECT COUNT(*) as count FROM kv').get() as { count: number };
    if (row.count > 0) return;

    const legacyPath = path.join(userDataPath, 'config.json');
    if (!fs.existsSync(legacyPath)) return;

    try {
      const raw = fs.readFileSync(legacyPath, 'utf8');
      const data = JSON.parse(raw) as Record<string, unknown>;
      if (!data || typeof data !== 'object') return;

      const entries = Object.entries(data);
      if (!entries.length) return;

      const now = Date.now();
      const insert = this.db.prepare(`
        INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)
      `);
      const migrate = this.db.transaction(() => {
        for (const [key, value] of entries) {
          insert.run(key, JSON.stringify(value), now);
        }
      });

      migrate();
      console.info(`Migrated ${entries.length} entries from electron-store.`);
    } catch (error) {
      console.warn('Failed to migrate electron-store data:', error);
    }
  }
}
