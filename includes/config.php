<?php declare(strict_types=1);

/**
 * 快活システム - 共通設定ファイル
 */

// ============================================================
// タイムゾーン設定
// ============================================================
date_default_timezone_set('Asia/Tokyo');

// ============================================================
// エラー表示設定（開発時はON）
// ============================================================
ini_set('display_errors', '1');
ini_set('display_startup_errors', '1');
error_reporting(E_ALL);

// ============================================================
// DB接続情報
// ============================================================
define('DB_HOST', 'localhost');
define('DB_NAME', 'kaikatsu');
define('DB_USER', 'root');
define('DB_PASS', '');
define('DB_CHARSET', 'utf8mb4');

// ============================================================
// サイト設定
// ============================================================
define('SITE_NAME', 'OrderTree');
define('BASE_PATH', dirname(__DIR__));
define('BASE_URL', '/kaikatsu-system');

// ============================================================
// エラーログ出力先（アプリ内 logs/ に月単位ファイルで集約）
// - デフォルトのシステムログ（Apache の error.log 等）に紛れず追跡しやすい
// - 月単位ファイル(php_error_YYYYMM.log)に分割し、肥大化やシステム側ローテで
//   消える問題を回避
// - ini_set で出力先を固定するため、既存の全 error_log() 呼び出しと PHP 自身の
//   エラーを呼び出し側無改修で自動集約できる
// ============================================================
ini_set('log_errors', '1');
if (!is_dir(BASE_PATH . '/logs')) {
    @mkdir(BASE_PATH . '/logs', 0755, true);
}
ini_set('error_log', BASE_PATH . '/logs/php_error_' . date('Ym') . '.log');

// ============================================================
// アップロード設定
// ============================================================
define('UPLOAD_PATH', BASE_PATH . '/uploads');
define('UPLOAD_URL', BASE_URL . '/uploads');
define('MAX_FILE_SIZE', 5 * 1024 * 1024); // 5MB
define('MAX_PHOTO_COUNT', 3);
define('ALLOWED_EXTENSIONS', ['jpg', 'jpeg', 'png', 'gif']);
define('ALLOWED_MIME_TYPES', ['image/jpeg', 'image/png', 'image/gif']);

// ============================================================
// セッション設定
// ============================================================
ini_set('session.cookie_httponly', '1');
ini_set('session.use_strict_mode', '1');
ini_set('session.use_only_cookies', '1');
ini_set('session.cookie_samesite', 'Lax');
ini_set('session.gc_maxlifetime', '3600'); // 1時間（GCの目安。実際の強制ログアウトは下記アイドルタイムアウトで担保）

// アイドルタイムアウト: 最後の操作からこの秒数を超えて無操作だと自動ログアウト（startSession で判定）
define('SESSION_IDLE_TIMEOUT', 1800); // 30分

// ============================================================
// 発注番号プレフィクス
// ============================================================
define('ORDER_PREFIX_REPAIR', 'REP');
define('ORDER_PREFIX_EQUIPMENT', 'EQU');
define('ORDER_PREFIX_PARTS', 'PTS');
define('ORDER_PREFIX_PROCUREMENT', 'REQ');
define('ORDER_PREFIX_SEAT_REPLACEMENT', 'SHT');
define('ORDER_PREFIX_CLUB_REPLACEMENT', 'ALT');  // 代替ゴルフクラブ発送依頼
define('ORDER_PREFIX_CHAIR_EQUIPMENT', 'MCE');   // マッサージチェア備品発注
define('ORDER_PREFIX_CHAIR_REPAIR', 'MCR');      // マッサージチェア修理依頼
define('ORDER_PREFIX_PELVIC_REPAIR', 'PCR');     // 骨盤底筋チェア修理依頼

// ============================================================
// ステータス定義
// ============================================================
define('STATUS_REQUESTED', 0);   // 依頼中
define('STATUS_ORDERED', 1);     // 発注済
define('STATUS_IN_PROGRESS', 2); // 修理待ち / 配達中
define('STATUS_DONE', 3);        // 修理済 / 納品済
define('STATUS_COMPLETED', 4);   // 完了

// ============================================================
// メール送信設定 (PHPMailer + SMTP)
// 環境ごとに値を差し替える。ローカル開発は Mailpit を想定。
//   Mailpit:  SMTP_HOST=localhost, SMTP_PORT=1025, SMTP_AUTH=false
//   Gmail:    SMTP_HOST=smtp.gmail.com, SMTP_PORT=587, SMTP_AUTH=true, SMTP_SECURE=tls
//   SendGrid: SMTP_HOST=smtp.sendgrid.net, SMTP_PORT=587, SMTP_AUTH=true, SMTP_USER=apikey
// ============================================================
define('SMTP_HOST',     'localhost');
define('SMTP_PORT',     1025);
define('SMTP_AUTH',     false);          // true で認証あり
define('SMTP_USER',     '');             // SMTP_AUTH=true のとき必須
define('SMTP_PASS',     '');             // SMTP_AUTH=true のとき必須
define('SMTP_SECURE',   '');             // '', 'tls', 'ssl' のいずれか
define('MAIL_FROM',     'noreply@kaikatsu.local');
define('MAIL_FROM_NAME','OrderTree');
// ローカル開発時に Mailpit 等を起動していない場合、true にすると
// 送信を試みず logs/mail.log に追記するだけにできる (障害切り分け用)。
// テストスクリプトから先に define されている場合はそちらを優先する（!defined ガード）。
if (!defined('MAIL_LOG_ONLY')) {
    define('MAIL_LOG_ONLY', false);
}
// 検証用: 定義すると「全メール」がこのアドレスへ転送される（本来の宛先は件名に保持）。
// 本番でメールを実宛先に飛ばす段階になったら、この行を削除/コメントアウトする。
// define('MAIL_OVERRIDE_TO', 'dev@example.com');
