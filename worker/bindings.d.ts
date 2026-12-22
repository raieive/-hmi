// D1 僅於部署時綁定。本機沒有 DB 時，getDb() 保留原本的檢查。
declare namespace Cloudflare {
  interface Env {
    DB?: D1Database;
  }
}
