<?php declare(strict_types=1);

/**
 * 快活システム - 発注登録API
 *
 * POST /api/orders/create.php
 * Content-Type: multipart/form-data
 *
 * 共通パラメータ:
 *   type: repair | equipment | parts | seat-replacement | chair-equipment | club-replacement | chair-repair
 *   category: fitness | golf
 *
 * 修理(repair)追加パラメータ:
 *   equipment_name, issue, comment(任意), unavail_dates(JSON), unavail_days(JSON),
 *   photos[](故障箇所・最大3枚), serial_photo(シリアルナンバー・必須1枚)
 *
 * シート交換(seat-replacement)追加パラメータ:
 *   equipment_name(マシン名), unavail_dates(JSON), unavail_days(JSON), photos[]
 *   ※ issue は "マシンのシート交換" 固定、category は "fitness" 固定
 *
 * 備品(equipment)追加パラメータ:
 *   items(JSON): [{product_id, qty}, ...]
 *
 * 部品(parts)追加パラメータ:
 *   parts_name, target_equipment, quantity, reason, photos[]
 *
 * チェア修理(chair-repair)追加パラメータ:
 *   applicant(申請者), serial_no(製造番号), issue, unavail_dates(JSON), unavail_days(JSON),
 *   photos[](故障箇所・最大3枚), serial_photo(シリアルナンバー・必須1枚)
 *   ※ category は "fitness" 固定・フィットネス取扱店のみ
 *
 * 骨盤底筋チェア修理(pelvic-repair)追加パラメータ（2026-12 追加）:
 *   confirmed(「トラブルの症状と確認事項」確認済み=1・必須), serial_no(半角英数字とハイフン),
 *   issue, unavail_dates(JSON), unavail_days(JSON), photos[](故障箇所・最大3枚・任意), serial_photo(シリアルナンバー・必須1枚)
 *   ※ category は "fitness" 固定・フィットネス取扱店のみ。金額・予算は持たない
 *   ※ 登録時は商品部に加えてフロムナウ様（仕入先マスタ）へも通知する
 */

require_once __DIR__ . '/../../includes/auth.php';
require_once __DIR__ . '/../../includes/db.php';
require_once __DIR__ . '/../../includes/functions.php';
require_once __DIR__ . '/../../includes/mailer.php';
require_once __DIR__ . '/../../includes/budget.php';
require_once __DIR__ . '/../../includes/budget_notify.php';

requireLogin();
requireMethod('POST');

$user = getCurrentUser();

// 店舗ユーザーのみ発注可能（admin/system/zone/area は閲覧のみ）
if ($user['role'] !== 'shop') {
    jsonError('店舗ユーザーのみ発注できます', 403);
}

// 送信サイズが post_max_size を超えると $_POST・$_FILES が空で届く。
// そのまま進むと「不正な発注種別」と誤って表示されるため、先に理由を返す
if (empty($_POST) && empty($_FILES) && (int)($_SERVER['CONTENT_LENGTH'] ?? 0) > 0) {
    jsonError('添付した写真の合計サイズが大きすぎます。写真の枚数を減らすか、サイズの小さい写真で再度お試しください。', 413);
}

$shopCode = $user['shop_code'];
$type = $_POST['type'] ?? '';
$category = $_POST['category'] ?? '';

// --- バリデーション ---
if (!in_array($type, ['repair', 'equipment', 'parts', 'seat-replacement', 'chair-equipment', 'club-replacement', 'chair-repair', 'pelvic-repair'], true)) {
    jsonError('不正な発注種別です');
}

// シート交換・チェア備品・チェア修理はカテゴリを fitness に強制（フロントからの値を信用しない）
if (in_array($type, ['seat-replacement', 'chair-equipment', 'chair-repair', 'pelvic-repair'], true)) {
    $category = 'fitness';
}
// 代替ゴルフクラブはカテゴリを golf に強制
if ($type === 'club-replacement') {
    $category = 'golf';
}

// チェア備品・代替ゴルフ・チェア修理は対象カテゴリを取り扱う店舗のみ発注可（フロントの出し分けを信用しない）
if (in_array($type, ['chair-equipment', 'club-replacement', 'chair-repair', 'pelvic-repair'], true)) {
    $catCheck = getOne(
        'SELECT 1 FROM shop_categories WHERE shop_code = :sc AND category_code = :cc',
        [':sc' => $shopCode, ':cc' => $category]
    );
    if ($catCheck === null) {
        jsonError('この店舗では当該カテゴリの発注はできません', 403);
    }
}

// カテゴリ存在チェック
$cat = getOne('SELECT code FROM categories WHERE code = :code AND is_active = 1', [':code' => $category]);
if (!$cat) {
    jsonError('不正なカテゴリです');
}

// 修理・チェア修理はシリアルナンバー写真が必須（添付漏れ防止。フロントの制御を信用しない）
if (in_array($type, ['repair', 'chair-repair', 'pelvic-repair'], true) && !isValidSerialPhotoUpload()) {
    // 添付はあるが形式・サイズで弾かれた場合は、その旨を伝える（webp 等で「添付してください」は紛らわしい）
    $attached = ($_FILES['serial_photo']['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_NO_FILE;
    jsonError($attached
        ? 'シリアルナンバーの写真は JPEG・PNG・GIF 形式（5MB以内）で添付してください'
        : 'シリアルナンバーの写真を添付してください');
}

try {
    beginTransaction();

    // 発注番号生成
    $orderId = generateOrderNumber($type, $shopCode);

    // ordersテーブルに共通レコード挿入
    execute(
        'INSERT INTO orders (id, type, category_code, status, shop_code, date, created_by)
         VALUES (:id, :type, :category, :status, :shop, :date, :created_by)',
        [
            ':id'         => $orderId,
            ':type'       => $type,
            ':category'   => $category,
            ':status'     => STATUS_REQUESTED,
            ':shop'       => $shopCode,
            ':date'       => date('Y-m-d'),
            ':created_by' => $user['id'],
        ]
    );

    // ステータス履歴に初期レコード
    execute(
        'INSERT INTO order_status_history (order_id, status, changed_by, memo)
         VALUES (:order_id, :status, :changed_by, :memo)',
        [
            ':order_id'   => $orderId,
            ':status'     => STATUS_REQUESTED,
            ':changed_by' => $user['name'], // 他の更新系と統一（ID でなく名前を記録）
            ':memo'       => '',
        ]
    );

    // --- 種別ごとの詳細テーブル ---
    switch ($type) {
        case 'repair':
            createRepairDetail($orderId);
            break;
        case 'seat-replacement':
            createSeatReplacementDetail($orderId);
            break;
        case 'equipment':
            createEquipmentItems($orderId);
            break;
        case 'chair-equipment':
            createEquipmentItems($orderId, true); // チェア備品のみ発注可
            break;
        case 'parts':
            createPartsDetail($orderId);
            break;
        case 'club-replacement':
            createClubReplacementDetail($orderId);
            break;
        case 'chair-repair':
            createChairRepairDetail($orderId);
            break;
        case 'pelvic-repair':
            createPelvicRepairDetail($orderId);
            break;
    }

    // --- 写真アップロード（修理・部品・シート交換・チェア修理・骨盤底筋チェア修理） ---
    if (in_array($type, ['repair', 'parts', 'seat-replacement', 'chair-repair', 'pelvic-repair'], true) && !empty($_FILES['photos'])) {
        uploadPhotos($orderId);
    }

    // --- シリアルナンバー写真（修理・チェア修理・骨盤底筋チェア修理・必須1枚） ---
    if (in_array($type, ['repair', 'chair-repair', 'pelvic-repair'], true)) {
        uploadSerialPhoto($orderId);
    }

    commit();

    // レスポンスを先にクライアントへ返してから商品部への発注通知メールを送る。
    // SMTP 応答時間 (本番: 1-3秒) を発注 UX に乗せないため。
    // 失敗時は error_log のみ (リトライしない設計)。
    jsonResponseAndContinue([
        'success'  => true,
        'order_id' => $orderId,
        'message'  => '発注を登録しました',
    ]);
    notifyProductDeptNewOrder($orderId, $type, $shopCode, $category, $user);
    if ($type === 'pelvic-repair') {
        notifyPelvicRepairPartner($orderId, $shopCode, $user);
    }

    // 備品発注のみ: 仮計上（確定実績＋未納品見込み）が四半期予算を新たに跨いだ場合、
    // ゾーン/エリアマネージャーへ【予算超過見込み】メールを送る。
    // 計上四半期は発注日（＝当日）基準。今回の発注は status=0 で既に DB に存在するため
    // getInflightPipelineTotal の集計に含まれる。
    if (isEquipmentLikeType($type)) {
        $amtRow = getOne('SELECT estimate_amount FROM orders WHERE id = :id', [':id' => $orderId]);
        $orderAmount = (int)($amtRow['estimate_amount'] ?? 0);
        if ($orderAmount > 0) {
            $today = date('Y-m-d');
            $budgetKey = resolveBudgetKeyByDate($shopCode, $category, $today);
            $orderForMail = [
                'id'            => $orderId,
                'shop_code'     => $shopCode,
                'category_code' => $category,
                'date'          => $today,
            ];
            notifyIfProvisionalQuarterBudgetCrossed($orderForMail, $orderAmount, $budgetKey);
        }
    }
    exit;
} catch (Exception $e) {
    rollback();
    error_log('Order create error: ' . $e->getMessage());
    // ユーザー向け文言（入力検証エラー）のみそのまま返す。PDO例外等はスキーマ情報が漏れるため汎用文言に落とす
    if ($e instanceof InvalidArgumentException) {
        jsonError('発注の登録に失敗しました: ' . $e->getMessage(), 400);
    }
    jsonError('発注の登録に失敗しました', 500);
}

// ========================================
// 修理発注の詳細登録
// ========================================
function createRepairDetail(string $orderId): void
{
    $equipmentName = trim($_POST['equipment_name'] ?? '');
    $issue = trim($_POST['issue'] ?? '');
    $comment = trim($_POST['comment'] ?? '');

    if ($equipmentName === '' || $issue === '') {
        throw new InvalidArgumentException('故障機材名と不具合内容は必須です');
    }
    if (mb_strlen($equipmentName) > 100) {
        throw new InvalidArgumentException('故障機材名は100文字以内で入力してください');
    }
    if (mb_strlen($comment) > 500) {
        throw new InvalidArgumentException('コメントは500文字以内で入力してください');
    }

    execute(
        'INSERT INTO order_repair_details (order_id, equipment_name, issue, comment)
         VALUES (:order_id, :equipment_name, :issue, :comment)',
        [
            ':order_id'       => $orderId,
            ':equipment_name' => $equipmentName,
            ':issue'          => $issue,
            ':comment'        => $comment !== '' ? $comment : null,
        ]
    );

    // 対応不可日時
    $unavailDates = json_decode($_POST['unavail_dates'] ?? '[]', true);
    if (is_array($unavailDates)) {
        foreach ($unavailDates as $ud) {
            if (empty($ud['date'])) continue;
            $isAllDay = !empty($ud['isAllDay']) ? 1 : 0;
            execute(
                'INSERT INTO order_repair_unavail_dates (order_id, date, is_all_day, time_start, time_end)
                 VALUES (:order_id, :date, :is_all_day, :time_start, :time_end)',
                [
                    ':order_id'   => $orderId,
                    ':date'       => $ud['date'],
                    ':is_all_day' => $isAllDay,
                    ':time_start' => $isAllDay ? null : ($ud['timeStart'] ?? null),
                    ':time_end'   => $isAllDay ? null : ($ud['timeEnd'] ?? null),
                ]
            );
        }
    }

    // 対応不可曜日
    $unavailDays = json_decode($_POST['unavail_days'] ?? '[]', true);
    if (is_array($unavailDays)) {
        foreach ($unavailDays as $day) {
            if (empty($day)) continue;
            execute(
                'INSERT INTO order_repair_unavail_days (order_id, day_of_week)
                 VALUES (:order_id, :day)',
                [':order_id' => $orderId, ':day' => $day]
            );
        }
    }
}

// ========================================
// シート交換発注の詳細登録
// ========================================
// 修理発注と同じステータスフロー/UI を持つが、issue は固定文言。
// 対応不可日時/曜日は order_repair_unavail_* テーブルを流用（order_id 参照のため type 非依存）。
function createSeatReplacementDetail(string $orderId): void
{
    $equipmentName = trim($_POST['equipment_name'] ?? '');

    if ($equipmentName === '') {
        throw new InvalidArgumentException('マシン名・品番は必須です');
    }
    if (mb_strlen($equipmentName) > 100) {
        throw new InvalidArgumentException('マシン名・品番は100文字以内で入力してください');
    }

    execute(
        'INSERT INTO order_seat_replacement_details (order_id, equipment_name, issue)
         VALUES (:order_id, :equipment_name, :issue)',
        [
            ':order_id'       => $orderId,
            ':equipment_name' => $equipmentName,
            ':issue'          => 'マシンのシート交換',
        ]
    );

    // 対応不可日時
    $unavailDates = json_decode($_POST['unavail_dates'] ?? '[]', true);
    if (is_array($unavailDates)) {
        foreach ($unavailDates as $ud) {
            if (empty($ud['date'])) continue;
            $isAllDay = !empty($ud['isAllDay']) ? 1 : 0;
            execute(
                'INSERT INTO order_repair_unavail_dates (order_id, date, is_all_day, time_start, time_end)
                 VALUES (:order_id, :date, :is_all_day, :time_start, :time_end)',
                [
                    ':order_id'   => $orderId,
                    ':date'       => $ud['date'],
                    ':is_all_day' => $isAllDay,
                    ':time_start' => $isAllDay ? null : ($ud['timeStart'] ?? null),
                    ':time_end'   => $isAllDay ? null : ($ud['timeEnd'] ?? null),
                ]
            );
        }
    }

    // 対応不可曜日
    $unavailDays = json_decode($_POST['unavail_days'] ?? '[]', true);
    if (is_array($unavailDays)) {
        foreach ($unavailDays as $day) {
            if (empty($day)) continue;
            execute(
                'INSERT INTO order_repair_unavail_days (order_id, day_of_week)
                 VALUES (:order_id, :day)',
                [':order_id' => $orderId, ':day' => $day]
            );
        }
    }
}

// ========================================
// 備品発注の明細登録
// ========================================
function createEquipmentItems(string $orderId, bool $chairOnly = false): void
{
    $items = json_decode($_POST['items'] ?? '[]', true);
    if (!is_array($items) || empty($items)) {
        throw new InvalidArgumentException('商品が選択されていません');
    }

    $totalAmount = 0;

    foreach ($items as $item) {
        $productId = (int)($item['product_id'] ?? 0);
        $qty = (int)($item['qty'] ?? 0);

        if ($productId <= 0 || $qty <= 0) continue;

        // 商品マスタから情報取得
        // チェア備品発注は is_chair_item=1 の商品のみ、通常の備品発注はそれ以外のみ発注可
        $product = getOne(
            'SELECT id, name, code, price,
                    (SELECT s.name FROM suppliers s WHERE s.id = p.supplier_id) AS supplier
             FROM products p WHERE p.id = :id AND p.is_active = 1
               AND p.is_chair_item = ' . ($chairOnly ? '1' : '0'),
            [':id' => $productId]
        );

        if (!$product) {
            throw new InvalidArgumentException("商品が見つかりません: ID={$productId}");
        }

        $subtotal = (int)$product['price'] * $qty;
        $totalAmount += $subtotal;

        execute(
            'INSERT INTO order_equipment_items (order_id, product_id, product_name, product_code, price, qty, supplier)
             VALUES (:order_id, :product_id, :name, :code, :price, :qty, :supplier)',
            [
                ':order_id'   => $orderId,
                ':product_id' => $productId,
                ':name'       => $product['name'],
                ':code'       => $product['code'],
                ':price'      => $product['price'],
                ':qty'        => $qty,
                ':supplier'   => $product['supplier'],
            ]
        );
    }

    // 見積金額を更新
    execute(
        'UPDATE orders SET estimate_amount = :amount WHERE id = :id',
        [':amount' => $totalAmount, ':id' => $orderId]
    );
}

// ========================================
// 部品発注の詳細登録
// ========================================
function createPartsDetail(string $orderId): void
{
    $partsName = trim($_POST['parts_name'] ?? '');
    $targetEquipment = trim($_POST['target_equipment'] ?? '');
    $quantity = (int)($_POST['quantity'] ?? 0);
    $reason = trim($_POST['reason'] ?? '');

    if ($partsName === '' || $quantity <= 0 || $reason === '') {
        throw new InvalidArgumentException('部品名、数量、発注理由は必須です');
    }
    if (mb_strlen($partsName) > 100) {
        throw new InvalidArgumentException('部品名・品番は100文字以内で入力してください');
    }
    if (mb_strlen($targetEquipment) > 100) {
        throw new InvalidArgumentException('対象機材は100文字以内で入力してください');
    }

    execute(
        'INSERT INTO order_parts_details (order_id, parts_name, target_equipment, quantity, reason)
         VALUES (:order_id, :parts_name, :target_equipment, :quantity, :reason)',
        [
            ':order_id'         => $orderId,
            ':parts_name'       => $partsName,
            ':target_equipment' => $targetEquipment,
            ':quantity'         => $quantity,
            ':reason'           => $reason,
        ]
    );
}

// ========================================
// 代替ゴルフクラブ発送依頼の詳細登録
// ========================================
function createClubReplacementDetail(string $orderId): void
{
    // 選択肢はフロントの値を信用せずサーバ側でも固定リストで検証する
    $validClubs = [
        '1W（ドライバー）', '3W', '5UT', '7UT',
        '6AI（6I）', '7AI（7I）', '8AI（8I）', '9AI（9I）',
        'PW（P）', 'SW（S）', 'AW（A）', 'PT（パター）',
    ];
    $validShafts = ['S', 'R', 'L'];

    $club   = trim($_POST['club'] ?? '');
    $shaft  = trim($_POST['shaft'] ?? '');
    $damage = trim($_POST['damage'] ?? '');

    if ($club === '' || $shaft === '' || $damage === '') {
        throw new InvalidArgumentException('破損クラブ、シャフト、破損状況は必須です');
    }
    if (!in_array($club, $validClubs, true)) {
        throw new InvalidArgumentException('破損クラブの選択値が不正です');
    }
    if (!in_array($shaft, $validShafts, true)) {
        throw new InvalidArgumentException('シャフトの選択値が不正です');
    }
    // 報告書（A4 1枚）に収まるよう 200文字・10行まで（画面側 js/club-replacement.js と同値）
    $damage = str_replace(["\r\n", "\r"], "\n", $damage);
    if (mb_strlen($damage) > 200) {
        throw new InvalidArgumentException('破損状況は200文字以内で入力してください');
    }
    if (substr_count($damage, "\n") + 1 > 10) {
        throw new InvalidArgumentException('破損状況は10行以内で入力してください');
    }

    execute(
        'INSERT INTO order_club_replacement_details (order_id, club, shaft, damage)
         VALUES (:order_id, :club, :shaft, :damage)',
        [
            ':order_id' => $orderId,
            ':club'     => $club,
            ':shaft'    => $shaft,
            ':damage'   => $damage,
        ]
    );
}

// ========================================
// チェア修理依頼の詳細登録
// ========================================
// 修理発注と同じステータスフロー/UI を持つ（isRepairLikeType 対象）。
// 機材は「マッサージチェア」固定のため機材名は持たず、申請者＋製造番号を記録する。
// 対応不可日時/曜日は order_repair_unavail_* テーブルを流用（order_id 参照のため type 非依存）。
function createChairRepairDetail(string $orderId): void
{
    $applicant = trim($_POST['applicant'] ?? '');
    $serialNo  = trim($_POST['serial_no'] ?? '');
    $issue     = trim($_POST['issue'] ?? '');

    if ($applicant === '' || $serialNo === '' || $issue === '') {
        throw new InvalidArgumentException('申請者、製造番号、不具合内容は必須です');
    }
    if (mb_strlen($applicant) > 50) {
        throw new InvalidArgumentException('申請者は50文字以内で入力してください');
    }
    if (mb_strlen($serialNo) > 50) {
        throw new InvalidArgumentException('製造番号は50文字以内で入力してください');
    }

    execute(
        'INSERT INTO order_chair_repair_details (order_id, serial_no, applicant, issue)
         VALUES (:order_id, :serial_no, :applicant, :issue)',
        [
            ':order_id'  => $orderId,
            ':serial_no' => $serialNo,
            ':applicant' => $applicant,
            ':issue'     => $issue,
        ]
    );

    // 対応不可日時（修理と同じテーブル・同じ形式）
    $unavailDates = json_decode($_POST['unavail_dates'] ?? '[]', true);
    if (is_array($unavailDates)) {
        foreach ($unavailDates as $ud) {
            if (empty($ud['date'])) continue;
            $isAllDay = !empty($ud['isAllDay']) ? 1 : 0;
            execute(
                'INSERT INTO order_repair_unavail_dates (order_id, date, is_all_day, time_start, time_end)
                 VALUES (:order_id, :date, :is_all_day, :time_start, :time_end)',
                [
                    ':order_id'   => $orderId,
                    ':date'       => $ud['date'],
                    ':is_all_day' => $isAllDay,
                    ':time_start' => $isAllDay ? null : ($ud['timeStart'] ?? null),
                    ':time_end'   => $isAllDay ? null : ($ud['timeEnd'] ?? null),
                ]
            );
        }
    }

    // 対応不可曜日
    $unavailDays = json_decode($_POST['unavail_days'] ?? '[]', true);
    if (is_array($unavailDays)) {
        foreach ($unavailDays as $day) {
            if (empty($day)) continue;
            execute(
                'INSERT INTO order_repair_unavail_days (order_id, day_of_week)
                 VALUES (:order_id, :day)',
                [':order_id' => $orderId, ':day' => $day]
            );
        }
    }
}

// ========================================
// 骨盤底筋チェア修理依頼の詳細登録（2026-12 追加）
// ========================================
// 機材は「骨盤底筋チェア」固定。修理の手配・完了はフロムナウ様がシステム上で更新する。
// 対応不可日時/曜日は order_repair_unavail_* テーブルを流用（order_id 参照のため type 非依存）。
function createPelvicRepairDetail(string $orderId): void
{
    $confirmed = ($_POST['confirmed'] ?? '') === '1';
    $serialNo  = trim($_POST['serial_no'] ?? '');
    $issue     = trim($_POST['issue'] ?? '');

    if (!$confirmed) {
        throw new InvalidArgumentException('「トラブルの症状と確認事項」の確認にチェックを入れてください');
    }
    if ($serialNo === '' || $issue === '') {
        throw new InvalidArgumentException('不具合内容とシリアルナンバーは必須です');
    }
    if (strlen($serialNo) > 50 || !preg_match('/\A[A-Za-z0-9-]+\z/', $serialNo)) {
        throw new InvalidArgumentException('シリアルナンバーは半角英数字とハイフン（-）50文字以内で入力してください');
    }
    if (mb_strlen($issue) > 1000) {
        throw new InvalidArgumentException('不具合内容は1000文字以内で入力してください');
    }

    execute(
        'INSERT INTO order_pelvic_repair_details (order_id, serial_no, issue, confirmed)
         VALUES (:order_id, :serial_no, :issue, 1)',
        [
            ':order_id'  => $orderId,
            ':serial_no' => $serialNo,
            ':issue'     => $issue,
        ]
    );

    // 対応不可日時（修理と同じテーブル・同じ形式）
    $unavailDates = json_decode($_POST['unavail_dates'] ?? '[]', true);
    if (is_array($unavailDates)) {
        foreach ($unavailDates as $ud) {
            if (empty($ud['date'])) continue;
            $isAllDay = !empty($ud['isAllDay']) ? 1 : 0;
            execute(
                'INSERT INTO order_repair_unavail_dates (order_id, date, is_all_day, time_start, time_end)
                 VALUES (:order_id, :date, :is_all_day, :time_start, :time_end)',
                [
                    ':order_id'   => $orderId,
                    ':date'       => $ud['date'],
                    ':is_all_day' => $isAllDay,
                    ':time_start' => $isAllDay ? null : ($ud['timeStart'] ?? null),
                    ':time_end'   => $isAllDay ? null : ($ud['timeEnd'] ?? null),
                ]
            );
        }
    }

    // 対応不可曜日
    $unavailDays = json_decode($_POST['unavail_days'] ?? '[]', true);
    if (is_array($unavailDays)) {
        foreach ($unavailDays as $day) {
            if (empty($day)) continue;
            execute(
                'INSERT INTO order_repair_unavail_days (order_id, day_of_week)
                 VALUES (:order_id, :day)',
                [':order_id' => $orderId, ':day' => $day]
            );
        }
    }
}

/**
 * 骨盤底筋チェア修理依頼の登録をフロムナウ様へ通知する。
 * 宛先は仕入先マスタで名称に「フロムナウ」を含む有効な仕入先のメールアドレス。
 * 見つからない・未設定の場合はログに残すだけ（商品部宛の通知は別途送信済み）。
 */
function notifyPelvicRepairPartner(string $orderId, string $shopCode, array $user): void
{
    $supplier = getOne(
        "SELECT name, email FROM suppliers
          WHERE is_active = 1 AND name LIKE :name AND email IS NOT NULL AND email <> ''
          ORDER BY sort_order, id LIMIT 1",
        [':name' => '%フロムナウ%']
    );
    if ($supplier === null) {
        error_log('pelvic-repair notify: supplier "フロムナウ" with email is not found');
        return;
    }

    $shop = getOne('SELECT name, phone, postal_code, address FROM shops WHERE code = :c', [':c' => $shopCode]);
    $shopName = $shop['name'] ?? $shopCode;
    $d = getOne('SELECT serial_no, issue FROM order_pelvic_repair_details WHERE order_id = :id', [':id' => $orderId]);

    $body  = "{$supplier['name']} ご担当者様\n\n";
    $body .= "{$shopName}から骨盤底筋チェアの修理依頼が登録されました。\n";
    $body .= "OrderTree の発注一覧から内容をご確認のうえ、修理の手配をお願いいたします。\n\n";
    $body .= "■ 発注番号: {$orderId}\n";
    $body .= "■ 店舗:     {$shopName} ({$shopCode})\n";
    if (($shop['phone'] ?? '') !== '') {
        $body .= "■ 電話番号: {$shop['phone']}\n";
    }
    if (($shop['address'] ?? '') !== '') {
        $postal = ($shop['postal_code'] ?? '') !== '' ? '〒' . $shop['postal_code'] . ' ' : '';
        $body .= "■ 住所:     {$postal}{$shop['address']}\n";
    }
    $body .= "■ 登録者:   {$user['name']}\n";
    $body .= "■ 登録日時: " . date('Y-m-d H:i:s') . "\n";
    if ($d) {
        $body .= "\n--- 詳細 ---\n対象機材: 骨盤底筋チェア\nシリアルナンバー: {$d['serial_no']}\n不具合内容: {$d['issue']}\n";
    }
    $body .= "\n対応不可日時・写真は OrderTree の発注詳細でご確認いただけます。\n";

    sendMail(
        [$supplier['email']],
        "【骨盤底筋チェア修理依頼】{$shopName} ({$orderId})",
        $body,
        ['html' => false]
    );
}

// ========================================
// 商品部への発注通知メール
// ========================================
/**
 * 店舗からの新規発注時に商品部へ通知メールを送る。
 * 失敗してもログに残すだけで業務処理は止めない。
 */
function notifyProductDeptNewOrder(string $orderId, string $type, string $shopCode, string $category, array $user): void
{
    // 宛先: system_settings.product_dept_email
    $row = getOne(
        "SELECT `value` FROM system_settings WHERE `key` = 'product_dept_email' AND is_active = 1"
    );
    $toEmail = $row['value'] ?? '';
    if ($toEmail === '') {
        error_log('product_dept_email is not set in system_settings');
        return;
    }

    // 店舗名・カテゴリ名を取得（メール文面の見栄え用）
    $shop = getOne('SELECT name FROM shops WHERE code = :c', [':c' => $shopCode]);
    $cat  = getOne('SELECT name FROM categories WHERE code = :c', [':c' => $category]);
    $shopName = $shop['name'] ?? $shopCode;
    $catName  = $cat['name']  ?? $category;

    $typeLabel = match ($type) {
        'repair'           => '修理発注',
        'equipment'        => '備品発注',
        'chair-equipment'  => 'マッサージチェア備品発注',
        'parts'            => '部品発注',
        'seat-replacement' => 'シート交換',
        'club-replacement' => '代替ゴルフクラブ発送依頼',
        'chair-repair'     => 'マッサージチェア修理依頼',
        'pelvic-repair'    => '骨盤底筋チェア修理依頼',
        default            => $type,
    };

    // 種別固有の概要
    $detail = '';
    switch ($type) {
        case 'repair':
            $r = getOne('SELECT equipment_name, issue, comment FROM order_repair_details WHERE order_id = :id', [':id' => $orderId]);
            if ($r) {
                $detail = "故障機材: {$r['equipment_name']}\n不具合内容: {$r['issue']}";
                if (($r['comment'] ?? '') !== '') {
                    $detail .= "\nコメント: {$r['comment']}";
                }
            }
            break;
        case 'seat-replacement':
            $r = getOne('SELECT equipment_name FROM order_seat_replacement_details WHERE order_id = :id', [':id' => $orderId]);
            if ($r) {
                $detail = "マシン名・品番: {$r['equipment_name']}\n依頼内容: マシンのシート交換";
            }
            break;
        case 'equipment':
        case 'chair-equipment':
            $items = query(
                'SELECT product_name, qty, price FROM order_equipment_items WHERE order_id = :id ORDER BY id',
                [':id' => $orderId]
            );
            $lines = [];
            $total = 0;
            foreach ($items as $it) {
                $sub = (int)$it['price'] * (int)$it['qty'];
                $total += $sub;
                $lines[] = sprintf('  - %s × %d  ¥%s', $it['product_name'], $it['qty'], number_format($sub));
            }
            if (!empty($lines)) {
                $detail = "発注商品:\n" . implode("\n", $lines) . "\n合計（参考）: ¥" . number_format($total);
            }
            break;
        case 'parts':
            $p = getOne('SELECT parts_name, target_equipment, quantity, reason FROM order_parts_details WHERE order_id = :id', [':id' => $orderId]);
            if ($p) {
                $detail = "部品名: {$p['parts_name']}\n対象機材: {$p['target_equipment']}\n数量: {$p['quantity']}\n発注理由: {$p['reason']}";
            }
            break;
        case 'club-replacement':
            $c = getOne('SELECT club, shaft, damage FROM order_club_replacement_details WHERE order_id = :id', [':id' => $orderId]);
            if ($c) {
                $detail = "破損クラブ: {$c['club']}\nシャフト: {$c['shaft']}\n破損状況: {$c['damage']}";
            }
            break;
        case 'chair-repair':
            $cr = getOne('SELECT serial_no, applicant, issue FROM order_chair_repair_details WHERE order_id = :id', [':id' => $orderId]);
            if ($cr) {
                $detail = "対象機材: マッサージチェア\n製造番号: {$cr['serial_no']}\n申請者: {$cr['applicant']}\n不具合内容: {$cr['issue']}";
            }
            break;
        case 'pelvic-repair':
            $pr = getOne('SELECT serial_no, issue FROM order_pelvic_repair_details WHERE order_id = :id', [':id' => $orderId]);
            if ($pr) {
                $detail = "対象機材: 骨盤底筋チェア\nシリアルナンバー: {$pr['serial_no']}\n不具合内容: {$pr['issue']}\n（修理の手配・完了はフロムナウ様が OrderTree 上で更新します）";
            }
            break;
    }

    $body  = "{$shopName}から{$typeLabel}が登録されました。\n\n";
    $body .= "■ 発注番号: {$orderId}\n";
    $body .= "■ 店舗:     {$shopName} ({$shopCode})\n";
    $body .= "■ カテゴリ: {$catName}\n";
    $body .= "■ 種別:     {$typeLabel}\n";
    $body .= "■ 登録者:   {$user['name']}\n";
    $body .= "■ 登録日時: " . date('Y-m-d H:i:s') . "\n";
    if ($detail !== '') {
        $body .= "\n--- 詳細 ---\n{$detail}\n";
    }
    $body .= "\n発注内容の確認・処理をお願いします。\n";

    sendMail(
        [$toEmail],
        "【{$typeLabel}】{$shopName} ({$orderId})",
        $body,
        ['html' => false]
    );
}

// ========================================
// 写真アップロード処理
// ========================================
function uploadPhotos(string $orderId): void
{
    $files = $_FILES['photos'];
    if (!is_array($files['name'])) return;

    $uploadDir = UPLOAD_PATH . '/orders/' . $orderId;
    if (!is_dir($uploadDir)) {
        mkdir($uploadDir, 0755, true);
    }

    $count = min(count($files['name']), MAX_PHOTO_COUNT);

    for ($i = 0; $i < $count; $i++) {
        if ($files['error'][$i] !== UPLOAD_ERR_OK) continue;
        if ($files['size'][$i] > MAX_FILE_SIZE) continue;

        $mime = $files['type'][$i];
        if (!in_array($mime, ALLOWED_MIME_TYPES, true)) continue;

        $ext = pathinfo($files['name'][$i], PATHINFO_EXTENSION);
        $ext = strtolower($ext);
        if (!in_array($ext, ALLOWED_EXTENSIONS, true)) continue;

        // MIMEはブラウザ申告値のため、実体が画像であることも検証する
        if (@getimagesize($files['tmp_name'][$i]) === false) continue;

        $filename = sprintf('%s_%d.%s', $orderId, $i + 1, $ext);
        $filePath = $uploadDir . '/' . $filename;
        $relativePath = 'uploads/orders/' . $orderId . '/' . $filename;

        if (move_uploaded_file($files['tmp_name'][$i], $filePath)) {
            execute(
                'INSERT INTO order_photos (order_id, photo_kind, file_path, original_filename, mime_type, file_size, sort_order)
                 VALUES (:order_id, :kind, :file_path, :original, :mime, :size, :sort)',
                [
                    ':order_id' => $orderId,
                    ':kind'      => 'damage',
                    ':file_path' => $relativePath,
                    ':original'  => $files['name'][$i],
                    ':mime'      => $mime,
                    ':size'      => $files['size'][$i],
                    ':sort'      => $i,
                ]
            );
        }
    }
}

// ========================================
// シリアルナンバー写真（必須1枚）
// ========================================
/**
 * $_FILES['serial_photo'] が有効な画像として添付されているか（登録前チェック用）。
 */
function isValidSerialPhotoUpload(): bool
{
    $f = $_FILES['serial_photo'] ?? null;
    if (!$f || !is_string($f['name'] ?? null)) return false;
    if (($f['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) return false;
    if (($f['size'] ?? 0) <= 0 || $f['size'] > MAX_FILE_SIZE) return false;
    if (!in_array($f['type'] ?? '', ALLOWED_MIME_TYPES, true)) return false;
    $ext = strtolower(pathinfo($f['name'], PATHINFO_EXTENSION));
    if (!in_array($ext, ALLOWED_EXTENSIONS, true)) return false;
    // MIMEはブラウザ申告値のため、実体が画像であることも検証する
    return @getimagesize($f['tmp_name']) !== false;
}

/**
 * シリアルナンバー写真を保存する（photo_kind='serial'）。
 * 呼び出し前に isValidSerialPhotoUpload() で検証済みである前提だが、
 * 保存失敗時は例外を投げて発注登録ごとロールバックする（必須写真のため）。
 */
function uploadSerialPhoto(string $orderId): void
{
    if (!isValidSerialPhotoUpload()) {
        throw new InvalidArgumentException('シリアルナンバーの写真を添付してください');
    }
    $f = $_FILES['serial_photo'];

    $uploadDir = UPLOAD_PATH . '/orders/' . $orderId;
    if (!is_dir($uploadDir)) {
        mkdir($uploadDir, 0755, true);
    }

    $ext = strtolower(pathinfo($f['name'], PATHINFO_EXTENSION));
    $filename = sprintf('%s_serial.%s', $orderId, $ext);
    $filePath = $uploadDir . '/' . $filename;
    $relativePath = 'uploads/orders/' . $orderId . '/' . $filename;

    if (!move_uploaded_file($f['tmp_name'], $filePath)) {
        throw new RuntimeException('シリアルナンバー写真の保存に失敗しました');
    }

    execute(
        'INSERT INTO order_photos (order_id, photo_kind, file_path, original_filename, mime_type, file_size, sort_order)
         VALUES (:order_id, :kind, :file_path, :original, :mime, :size, :sort)',
        [
            ':order_id'  => $orderId,
            ':kind'      => 'serial',
            ':file_path' => $relativePath,
            ':original'  => $f['name'],
            ':mime'      => $f['type'],
            ':size'      => $f['size'],
            ':sort'      => 0,
        ]
    );
}
