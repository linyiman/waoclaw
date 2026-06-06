/**
 * 应用常量定义
 * 
 * 本文件定义 WaoClawAI 应用的核心常量，包括：
 * - 应用名称和标识符
 * - 数据库文件名
 * 
 * 这些常量在整个应用中被多处引用，确保命名一致性。
 */

/** 应用程序显示名称，用于窗口标题、任务栏、系统托盘等位置 */
export const APP_NAME = 'WaoClawAI';

/** 应用程序唯一标识符，用于单例锁、协议注册等场景 */
export const APP_ID = 'WaoClawAI';

/** SQLite 数据库文件名，存储在用户数据目录下 */
export const DB_FILENAME = 'WaoClawAI.sqlite';
