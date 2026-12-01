<?php declare(strict_types=1);

/**
 * 快活システム - 発注写真配信API
 * GET /api/photo.php?id={photo_id}
 *
 * セキュリティ要件:
 *   - ログイン必須
 *   - 店舗ユーザーは自店の発注写真のみ閲覧可
 *   - 管理者は全店舗の発注写真を閲覧可
 *   - uploads/ ディレクトリは Apache レベルで全アクセス禁止
 *   - 写真は本APIを介してのみ配信する
 */

require_once __DIR__ . '/../includes/functions.php';
require_once __DIR__ . '/../includes/auth.php';

try {
    requireMethod('GET');
    requireLogin();

    $photoId = filter_input(INPUT_GET, 'id', FILTER_VALIDATE_INT, [
        'options' => ['min_range' => 1],
    ]);

    if ($photoId === null || $photoId === false) {
        http_response_code(400);
        exit;
    }

    // 写真情報＋発注の店舗コードを取得
    $row = getOne(
        'SELECT p.order_id, p.photo_kind, p.sort_order, p.file_path, p.original_filename, p.mime_type, o.shop_code, o.type AS order_type
           FROM order_photos p
           JOIN orders o ON p.order_id = o.id
          WHERE p.id = :id',
        [':id' => $photoId]
    );

    if ($row === null) {
        http_response_code(404);
        exit;
    }

    // 所有者チェック: ロール別の閲覧スコープ
    //   - admin/system: 全店参照可
    //   - shop: 自店のみ
    //   - zone: 自分の zone 配下のエリアに属する店舗のみ
    //   - area: 自分の area 配下の店舗のみ
    //   - partner/partner_view: 骨盤底筋チェア修理（pelvic-repair）の写真のみ（全店）
    $user = getCurrentUser();
    $allowed = false;
    if (in_array($user['role'], ['admin', 'system'], true)) {
        $allowed = true;
    } elseif ($user['role'] === 'shop') {
        $allowed = ($user['shop_code'] === $row['shop_code']);
    } elseif ($user['role'] === 'zone' && !empty($user['zone_code'])) {
        $check = getOne(
            'SELECT 1 FROM shops s
              JOIN areas a ON s.area_code = a.code
             WHERE s.code = :sc AND a.zone_code = :zc',
            [':sc' => $row['shop_code'], ':zc' => $user['zone_code']]
        );
        $allowed = ($check !== null);
    } elseif ($user['role'] === 'area' && !empty($user['area_code'])) {
        $check = getOne(
            'SELECT 1 FROM shops WHERE code = :sc AND area_code = :ac',
            [':sc' => $row['shop_code'], ':ac' => $user['area_code']]
        );
        $allowed = ($check !== null);
    } elseif (isPartnerRole($user['role'])) {
        $allowed = ($row['order_type'] === 'pelvic-repair');
    }
    if (!$allowed) {
        http_response_code(403);
        exit;
    }

    // ファイル絶対パスを安全に構築（パストラバーサル対策）
    $baseDir   = realpath(__DIR__ . '/../uploads');
    $candidate = realpath(__DIR__ . '/../' . $row['file_path']);

    if ($baseDir === false || $candidate === false) {
        http_response_code(404);
        exit;
    }

    // 解決後パスが uploads/ 配下であることを確認
    if (strncmp($candidate, $baseDir . DIRECTORY_SEPARATOR, strlen($baseDir) + 1) !== 0) {
        http_response_code(403);
        exit;
    }

    if (!is_file($candidate) || !is_readable($candidate)) {
        http_response_code(404);
        exit;
    }

    // MIMEタイプ決定
    $mimeType = $row['mime_type'] ?? '';
    if ($mimeType === '' || $mimeType === null) {
        $mimeType = mime_content_type($candidate) ?: 'application/octet-stream';
    }

    // 許可するMIMEのみ配信（白リスト方式）
    $allowedMimes = [
        'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/heic',
    ];
    if (!in_array($mimeType, $allowedMimes, true)) {
        http_response_code(403);
        exit;
    }

    // サムネイル要求の場合は GD で縮小して返す（軽量化のため）
    $sizeParam = $_GET['size'] ?? '';
    if ($sizeParam === 'thumb' && function_exists('imagecreatetruecolor')) {
        $thumbBin = generateThumbnail($candidate, $mimeType, 200);
        if ($thumbBin !== null) {
            // サムネイルは PNG/JPEG/WebP 元タイプを尊重しつつ JPEG で返却（軽量化）
            header('Content-Type: image/jpeg');
            header('Cache-Control: private, max-age=86400');
            header('X-Content-Type-Options: nosniff');
            echo $thumbBin;
            exit;
        }
        // 失敗時は原寸にフォールバック
    }

    // dl=1: 添付用ダウンロード。ファイル名は「発注番号_写真種別_連番.拡張子」をサーバ側で付与
    // （メール下書きの添付運用: 発注番号・写真種別によるファイル名の自動付与）
    if (($_GET['dl'] ?? '') === '1') {
        $ext = strtolower(pathinfo((string)$row['original_filename'], PATHINFO_EXTENSION));
        if ($ext === '') {
            $ext = strtolower(pathinfo($candidate, PATHINFO_EXTENSION)) ?: 'jpg';
        }
        $kind = $row['photo_kind'] ?: 'damage';
        if ($kind === 'serial') {
            $dlName = sprintf('%s_シリアル.%s', $row['order_id'], $ext);
        } else {
            // 同一発注内の damage 写真での並び順（sort_order, id）から連番を算出
            $seqRow = getOne(
                "SELECT COUNT(*) AS seq FROM order_photos
                  WHERE order_id = :oid AND COALESCE(photo_kind, 'damage') <> 'serial'
                    AND (sort_order < :so OR (sort_order = :so2 AND id <= :pid))",
                [':oid' => $row['order_id'], ':so' => $row['sort_order'], ':so2' => $row['sort_order'], ':pid' => $photoId]
            );
            $dlName = sprintf('%s_故障箇所_%d.%s', $row['order_id'], (int)($seqRow['seq'] ?? 1), $ext);
        }
        $asciiFallback = sprintf('%s_%s.%s', $row['order_id'], $kind, $ext);
        header('Content-Type: ' . $mimeType);
        header('Content-Length: ' . filesize($candidate));
        header(sprintf(
            "Content-Disposition: attachment; filename=\"%s\"; filename*=UTF-8''%s",
            $asciiFallback,
            rawurlencode($dlName)
        ));
        header('Cache-Control: private, no-store');
        header('X-Content-Type-Options: nosniff');
        readfile($candidate);
        exit;
    }

    // キャッシュ制御（同一ユーザー内ではキャッシュ可）
    header('Content-Type: ' . $mimeType);
    header('Content-Length: ' . filesize($candidate));
    header('Cache-Control: private, max-age=3600');
    header('X-Content-Type-Options: nosniff');

    readfile($candidate);
    exit;
} catch (Throwable $e) {
    error_log('Photo API error: ' . $e->getMessage());
    http_response_code(500);
    exit;
}

/**
 * GDでサムネイル生成（長辺 $maxSize に縮小、JPEG バイナリで返す）
 * 失敗時は null を返す
 */
function generateThumbnail(string $path, string $mimeType, int $maxSize = 200): ?string
{
    $src = null;
    switch ($mimeType) {
        case 'image/jpeg':
            if (function_exists('imagecreatefromjpeg')) $src = @imagecreatefromjpeg($path);
            break;
        case 'image/png':
            if (function_exists('imagecreatefrompng')) $src = @imagecreatefrompng($path);
            break;
        case 'image/gif':
            if (function_exists('imagecreatefromgif')) $src = @imagecreatefromgif($path);
            break;
        case 'image/webp':
            if (function_exists('imagecreatefromwebp')) $src = @imagecreatefromwebp($path);
            break;
        default:
            return null;
    }
    if ($src === null || $src === false) return null;

    $w = imagesx($src);
    $h = imagesy($src);
    if ($w <= 0 || $h <= 0) { imagedestroy($src); return null; }

    // 既に十分小さい場合は元のJPEGを返す（再エンコードなし）
    if ($w <= $maxSize && $h <= $maxSize && $mimeType === 'image/jpeg') {
        imagedestroy($src);
        return file_get_contents($path) ?: null;
    }

    $scale = min($maxSize / $w, $maxSize / $h, 1.0);
    $newW = max(1, (int)round($w * $scale));
    $newH = max(1, (int)round($h * $scale));

    $dst = imagecreatetruecolor($newW, $newH);
    // 白背景（透過 PNG/WebP を JPEG にする場合の対策）
    $bg = imagecolorallocate($dst, 255, 255, 255);
    imagefilledrectangle($dst, 0, 0, $newW, $newH, $bg);

    imagecopyresampled($dst, $src, 0, 0, 0, 0, $newW, $newH, $w, $h);

    ob_start();
    imagejpeg($dst, null, 80);
    $bin = ob_get_clean();

    imagedestroy($src);
    imagedestroy($dst);

    return is_string($bin) ? $bin : null;
}
