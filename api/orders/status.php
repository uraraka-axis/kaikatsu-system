<?php declare(strict_types=1);

/**
 * 快活システム - ステータス変更API
 *
 * POST /api/orders/status.php
 * リクエスト:
 *   { "order_id": "REP-S01-20260301-0001", "action": "order", ... }
 */

require_once __DIR__ . '/../../includes/auth.php';
require_once __DIR__ . '/../../includes/db.php';
require_once __DIR__ . '/../../includes/functions.php';
require_once __DIR__ . '/../../includes/budget.php';

requireLogin();
requireMethod('POST');

$user  = getCurrentUser();
$input = getJsonInput();

// --- バリデーション ---
$orderId = trim($input['order_id'] ?? '');
$action  = trim($input['action'] ?? '');

if ($orderId === '') {
    jsonError('発注番号が指定されていません');
}

// arrange / pelvic-complete は骨盤底筋チェア修理（type=pelvic-repair）専用。
// 依頼中(0) → 修理手配済(1) → 完了(4) の3段階で、フロムナウ様（role=partner）だけが更新する。
$validActions = ['order', 'to-delivering', 'repair-done', 'delivery-done', 'complete', 'arrange', 'pelvic-complete'];
if (!in_array($action, $validActions, true)) {
    jsonError('不正なアクションです');
}

// --- 発注データ取得 ---
$order = getOne('SELECT * FROM orders WHERE id = :id', [':id' => $orderId]);
if ($order === null) {
    jsonError('発注が見つかりません', 404);
}
if ($order['cancelled_at'] !== null) {
    jsonError('取消された発注は操作できません', 400);
}

$currentStatus = (int)$order['status'];
$orderType     = $order['type'];

// 骨盤底筋チェア修理は専用アクションのみ。他種別では専用アクションを使えない
$isPelvicAction = in_array($action, ['arrange', 'pelvic-complete'], true);
if (($orderType === 'pelvic-repair') !== $isPelvicAction) {
    jsonError('この発注では実行できない操作です');
}

// --- アクション別バリデーション＆権限チェック ---
$newStatus   = null;
$updateCols  = [];
$updateVals  = [];
$orderItems    = null; // 備品 0→1 で明細単価を編集する場合のみセット（[{id, price}]）
$completeItems = null; // 備品 3→4(完了) で明細単価を編集する場合のみセット（[{id, price}]）

switch ($action) {
    case 'order':
        // 0→1: admin only, estimate_amount required
        if ($user['role'] !== 'admin') {
            jsonError('権限がありません', 403);
        }
        if ($currentStatus !== 0) {
            jsonError('依頼中の発注のみ発注済に変更できます');
        }
        $newStatus = 1;

        // 備品は明細単価を編集できる。items 指定時は estimate_amount を
        // Σ(price × qty) でトランザクション内に再計算する（合計1欄だけの編集をやめ、
        // 発注済後の明細編集と同じ粒度を発注確定時にも提供する）。
        if ($orderType === 'club-replacement') {
            // 代替ゴルフクラブは金額の概念なし（レンタル代替品のため見積不要・予算計上なし）
        } elseif ($orderType === 'seat-replacement') {
            // シート交換の 0→1 は「見積依頼済」（業者へ見積を依頼した段階）のため金額は入力しない。
            // 見積金額は 1→2（修理待ちにする）で入力する（2026-12 変更）
        } elseif (isEquipmentLikeType($orderType) && isset($input['items']) && is_array($input['items'])) {
            $orderItems = [];
            foreach ($input['items'] as $item) {
                $itemId = filter_var($item['id'] ?? null, FILTER_VALIDATE_INT);
                if ($itemId === false || $itemId === null || $itemId <= 0) {
                    jsonError('明細IDが不正です');
                }
                $price = validateAmountInput($item['price'] ?? null, '単価', 0);
                $orderItems[] = ['id' => $itemId, 'price' => $price];
            }
            // 実際の値はトランザクション内の再計算で上書きする（プレースホルダ）
            $updateCols[] = 'estimate_amount = :estimate_amount';
            $updateVals[':estimate_amount'] = 0;
        } else {
            $estimateAmount = $input['estimate_amount'] ?? null;
            if ($estimateAmount === null || $estimateAmount === '') {
                jsonError('見積金額は必須です');
            }
            $estimateAmount = validateAmountInput($estimateAmount, '見積金額', 1);
            $updateCols[] = 'estimate_amount = :estimate_amount';
            $updateVals[':estimate_amount'] = $estimateAmount;
        }

        // delivery_date (equipment/parts) or repair_schedule_date (repair/seat-replacement)
        if (isRepairLikeType($orderType)) {
            $repairScheduleDate = $input['repair_schedule_date'] ?? null;
            if ($repairScheduleDate !== null && $repairScheduleDate !== '') {
                $updateCols[] = 'delivery_date = delivery_date'; // no-op placeholder; update detail table
                // repair_schedule_date は詳細テーブル (order_repair_details / order_seat_replacement_details) に保存
            }
        } else {
            $deliveryDate = $input['delivery_date'] ?? null;
            if ($deliveryDate !== null && $deliveryDate !== '') {
                $updateCols[] = 'delivery_date = :delivery_date';
                $updateVals[':delivery_date'] = $deliveryDate;
            }
        }
        break;

    case 'to-delivering':
        // 1→2: admin only (全種別 — 備品も商品部の手動運用に変更)
        if ($user['role'] !== 'admin') {
            jsonError('権限がありません', 403);
        }
        if ($currentStatus !== 1) {
            jsonError(($orderType === 'seat-replacement' ? '見積依頼済' : '発注済') . 'の発注のみ変更できます');
        }
        $newStatus = 2;

        // シート交換: 見積依頼済→修理待ち で見積金額と作業予定日を入力する（必須）
        if ($orderType === 'seat-replacement') {
            $estimateAmount = $input['estimate_amount'] ?? null;
            if ($estimateAmount === null || $estimateAmount === '') {
                jsonError('見積金額は必須です');
            }
            $estimateAmount = validateAmountInput($estimateAmount, '見積金額', 1);
            $updateCols[] = 'estimate_amount = :estimate_amount';
            $updateVals[':estimate_amount'] = $estimateAmount;

            $repairScheduleDate = $input['repair_schedule_date'] ?? null;
            if ($repairScheduleDate === null || $repairScheduleDate === '') {
                jsonError('作業予定日は必須です');
            }
        }
        break;

    case 'arrange':
        // 骨盤底筋チェア修理 0→1（修理手配済）: フロムナウ様のみ・修理予定日は必須
        if ($user['role'] !== 'partner') {
            jsonError('権限がありません', 403);
        }
        if ($currentStatus !== 0) {
            jsonError('依頼中の修理依頼のみ修理手配済にできます');
        }
        if (!isValidDateString($input['repair_schedule_date'] ?? null)) {
            jsonError('修理予定日を入力してください');
        }
        $newStatus = 1;
        break;

    case 'pelvic-complete':
        // 骨盤底筋チェア修理 1→4（完了）: フロムナウ様のみ・修理完了日は必須
        if ($user['role'] !== 'partner') {
            jsonError('権限がありません', 403);
        }
        if ($currentStatus !== 1) {
            jsonError('修理手配済の修理依頼のみ完了にできます');
        }
        if (!isValidDateString($input['repair_completed_date'] ?? null)) {
            jsonError('修理完了日を入力してください');
        }
        $newStatus = 4;
        break;

    case 'repair-done':
        // 2→3: store only, repair-like type (repair / seat-replacement), own shop
        if ($user['role'] !== 'shop') {
            jsonError('店舗ユーザーのみ実行できます', 403);
        }
        if ($order['shop_code'] !== $user['shop_code']) {
            jsonError('自店の発注のみ変更できます', 403);
        }
        if (!isRepairLikeType($orderType)) {
            jsonError('修理・シート交換・チェア修理発注のみ変更できます');
        }
        if ($currentStatus !== 2) {
            jsonError('修理待ちの発注のみ変更できます');
        }
        $repairCompletedDate = $input['repair_completed_date'] ?? null;
        if ($repairCompletedDate === null || $repairCompletedDate === '') {
            jsonError(($orderType === 'seat-replacement' ? '作業' : '修理') . '完了日は必須です');
        }
        $newStatus = 3;
        break;

    case 'delivery-done':
        // 2→3: store only, equipment/parts, own shop
        if ($user['role'] !== 'shop') {
            jsonError('店舗ユーザーのみ実行できます', 403);
        }
        if ($order['shop_code'] !== $user['shop_code']) {
            jsonError('自店の発注のみ変更できます', 403);
        }
        if (!in_array($orderType, ['equipment', 'chair-equipment', 'parts', 'club-replacement'], true)) {
            jsonError('備品・部品・代替ゴルフ発注のみ変更できます');
        }
        if ($currentStatus !== 2) {
            jsonError('配達中の発注のみ変更できます');
        }
        $newStatus = 3;
        // actual_delivery_date は必須（予算計上月の決定キー。代替ゴルフは金額なしだが納品日として記録）
        $actualDeliveryDate = $input['actual_delivery_date'] ?? null;
        if ($actualDeliveryDate === null || $actualDeliveryDate === '') {
            jsonError('納品実績日は必須です');
        }
        $updateCols[] = 'actual_delivery_date = :actual_delivery_date';
        $updateVals[':actual_delivery_date'] = $actualDeliveryDate;
        break;

    case 'complete':
        // 3→4
        //   通常種別: admin only
        //   代替ゴルフ: 店舗の完了報告（破損クラブ＋報告書を返送した旨 + 返送日）
        if ($orderType === 'club-replacement') {
            if ($user['role'] !== 'shop') {
                jsonError('店舗ユーザーのみ実行できます', 403);
            }
            if ($order['shop_code'] !== $user['shop_code']) {
                jsonError('自店の発注のみ変更できます', 403);
            }
            if ($currentStatus !== 3) {
                jsonError('納品済の発注のみ完了にできます');
            }
            $returnedDate = $input['returned_date'] ?? null;
            if ($returnedDate === null || $returnedDate === '') {
                jsonError('返送日は必須です');
            }
            // 返送確認チェック（フロントの制御を信用しない）
            if (($input['return_confirmed'] ?? false) !== true) {
                jsonError('破損クラブと報告書を返送した旨のチェックが必要です');
            }
            // 報告書が店舗で一度も印刷されていなければ完了不可（同封すべき報告書が存在しないため）
            $printedRow = getOne(
                'SELECT report_printed_at FROM order_club_replacement_details WHERE order_id = :oid',
                [':oid' => $orderId]
            );
            if (empty($printedRow['report_printed_at'])) {
                jsonError('報告書が印刷されていません。「報告書を印刷」から印刷して同封してください');
            }
            $newStatus = 4;
            break; // 金額の更新は行わない（代替ゴルフは金額なし）
        }
        if ($user['role'] !== 'admin') {
            jsonError('権限がありません', 403);
        }
        if ($currentStatus !== 3) {
            jsonError('納品済/修理済の発注のみ完了にできます');
        }
        $newStatus = 4;

        // 最終金額が必須なのは「見積ベース」の種別（修理・シート交換・部品）。
        // 備品はカタログ単価ベースのため任意（未入力なら見積額を最終額に適用）。
        $finalRequired = isRepairLikeType($orderType) || $orderType === 'parts';
        if ($finalRequired) {
            $finalAmount = $input['final_amount'] ?? null;
            if ($finalAmount === null || $finalAmount === '') {
                $typeLabel = match ($orderType) {
                    'seat-replacement' => 'シート交換',
                    'parts'            => '部品',
                    'chair-repair'     => 'チェア修理',
                    default            => '修理',
                };
                jsonError($typeLabel . '発注の最終金額は必須です');
            }
            // 0円は許容（業者都合などで結局納品されなかった場合の実績）。マイナスのみ不可。
            $finalAmount = validateAmountInput($finalAmount, '最終金額', 0);
            $updateCols[] = 'final_amount = :final_amount';
            $updateVals[':final_amount'] = $finalAmount;
        } else {
            // equipment: 明細単位に最終単価を編集できる。items 指定時は final_amount を
            // Σ(price × qty) でトランザクション内に再計算する（一部未納品は単価0、全未納品は0円）。
            // items が無い場合は単一の最終金額（任意・0円許容）、未入力なら見積額を適用。
            if (isset($input['items']) && is_array($input['items'])) {
                $completeItems = [];
                foreach ($input['items'] as $item) {
                    $itemId = filter_var($item['id'] ?? null, FILTER_VALIDATE_INT);
                    if ($itemId === false || $itemId === null || $itemId <= 0) {
                        jsonError('明細IDが不正です');
                    }
                    $price = validateAmountInput($item['price'] ?? null, '単価', 0);
                    $completeItems[] = ['id' => $itemId, 'price' => $price];
                }
                // 実際の値はトランザクション内の再計算で上書きする（プレースホルダ）
                $updateCols[] = 'final_amount = :final_amount';
                $updateVals[':final_amount'] = 0;
            } else {
                $finalAmount = $input['final_amount'] ?? null;
                if ($finalAmount !== null && $finalAmount !== '') {
                    // 0円は許容（業者都合などで結局納品されなかった場合の実績）。マイナスのみ不可。
                    $finalAmount = validateAmountInput($finalAmount, '最終金額', 0);
                    $updateCols[] = 'final_amount = :final_amount';
                    $updateVals[':final_amount'] = $finalAmount;
                } else {
                    $updateCols[] = 'final_amount = estimate_amount';
                }
            }
        }

        // actual_delivery_date
        $actualDeliveryDate = $input['actual_delivery_date'] ?? null;
        if ($actualDeliveryDate !== null && $actualDeliveryDate !== '') {
            $updateCols[] = 'actual_delivery_date = :actual_delivery_date';
            $updateVals[':actual_delivery_date'] = $actualDeliveryDate;
        }
        break;
}

// --- トランザクション実行 ---
$memo = $input['memo'] ?? '';

try {
    beginTransaction();

    // 0. 備品 0→1 の明細単価編集: 単価を更新し estimate_amount を Σ(price × qty) で再計算
    if ($action === 'order' && $orderItems !== null) {
        foreach ($orderItems as $it) {
            $owns = getOne(
                'SELECT id FROM order_equipment_items WHERE id = :iid AND order_id = :oid',
                [':iid' => $it['id'], ':oid' => $orderId]
            );
            if ($owns === null) {
                throw new InvalidArgumentException('明細ID ' . $it['id'] . ' はこの発注に属していません');
            }
            execute(
                'UPDATE order_equipment_items SET price = :p WHERE id = :iid',
                [':p' => $it['price'], ':iid' => $it['id']]
            );
        }
        $sumRow = getOne(
            'SELECT COALESCE(SUM(price * qty), 0) AS total
               FROM order_equipment_items WHERE order_id = :oid',
            [':oid' => $orderId]
        );
        $recalc = (int)$sumRow['total'];
        if ($recalc <= 0) {
            throw new InvalidArgumentException('見積金額（明細合計）は1以上である必要があります');
        }
        if ($recalc > AMOUNT_MAX) {
            throw new InvalidArgumentException('見積金額（明細合計）は' . number_format(AMOUNT_MAX) . '円以内になるよう単価を入力してください');
        }
        $updateVals[':estimate_amount'] = $recalc;
    }

    // 0b. 備品 3→4(完了) の明細単価編集: 単価を更新し final_amount を Σ(price × qty) で再計算。
    //     一部/全部の未納品は単価0で表現できるため、合計0円も許容する。
    if ($action === 'complete' && $completeItems !== null) {
        foreach ($completeItems as $it) {
            $owns = getOne(
                'SELECT id FROM order_equipment_items WHERE id = :iid AND order_id = :oid',
                [':iid' => $it['id'], ':oid' => $orderId]
            );
            if ($owns === null) {
                throw new InvalidArgumentException('明細ID ' . $it['id'] . ' はこの発注に属していません');
            }
            execute(
                'UPDATE order_equipment_items SET price = :p WHERE id = :iid',
                [':p' => $it['price'], ':iid' => $it['id']]
            );
        }
        $sumRow = getOne(
            'SELECT COALESCE(SUM(price * qty), 0) AS total
               FROM order_equipment_items WHERE order_id = :oid',
            [':oid' => $orderId]
        );
        if ((int)$sumRow['total'] > AMOUNT_MAX) {
            throw new InvalidArgumentException('最終金額（明細合計）は' . number_format(AMOUNT_MAX) . '円以内になるよう単価を入力してください');
        }
        $updateVals[':final_amount'] = (int)$sumRow['total']; // 0円許容
    }

    // to-delivering(1→2) でも 納品予定日(備品/部品) を更新できる（修理ライクは詳細テーブルで処理）
    if ($action === 'to-delivering' && !isRepairLikeType($orderType)) {
        $dd = $input['delivery_date'] ?? null;
        if ($dd !== null && $dd !== '') {
            $updateCols[] = 'delivery_date = :delivery_date';
            $updateVals[':delivery_date'] = $dd;
        }
    }

    // 1. orders テーブル更新
    $updateCols[] = 'status = :new_status';
    $updateVals[':new_status'] = $newStatus;
    $updateVals[':order_id']   = $orderId;

    $updateSql = 'UPDATE orders SET ' . implode(', ', $updateCols) . ' WHERE id = :order_id';
    execute($updateSql, $updateVals);

    // 2. 詳細テーブル更新（修理ライク固有フィールド: 修理 / シート交換）
    if (isRepairLikeType($orderType)) {
        $detailTable = getRepairLikeDetailTable($orderType);
        if ($action === 'order' || $action === 'to-delivering') {
            // 発注済(0→1) に加え、修理待ち(1→2) のダイアログでも修理予定日を更新できる
            $repairScheduleDate = $input['repair_schedule_date'] ?? null;
            if ($repairScheduleDate !== null && $repairScheduleDate !== '') {
                execute(
                    "UPDATE {$detailTable} SET repair_schedule_date = :rsd WHERE order_id = :oid",
                    [':rsd' => $repairScheduleDate, ':oid' => $orderId]
                );
            }
        } elseif ($action === 'repair-done') {
            execute(
                "UPDATE {$detailTable} SET repair_completed_date = :rcd WHERE order_id = :oid",
                [':rcd' => $input['repair_completed_date'], ':oid' => $orderId]
            );
        }
    }

    // 2a. 骨盤底筋チェア修理: 修理予定日／修理完了日を詳細テーブルに記録（金額・予算は持たない）
    if ($action === 'arrange') {
        execute(
            'UPDATE order_pelvic_repair_details SET repair_schedule_date = :rsd WHERE order_id = :oid',
            [':rsd' => $input['repair_schedule_date'], ':oid' => $orderId]
        );
    } elseif ($action === 'pelvic-complete') {
        execute(
            'UPDATE order_pelvic_repair_details SET repair_completed_date = :rcd WHERE order_id = :oid',
            [':rcd' => $input['repair_completed_date'], ':oid' => $orderId]
        );
    }

    // 2b. 代替ゴルフクラブ: 完了報告で返送日を詳細テーブルに記録
    if ($orderType === 'club-replacement' && $action === 'complete') {
        execute(
            'UPDATE order_club_replacement_details SET returned_date = :rd WHERE order_id = :oid',
            [':rd' => $input['returned_date'], ':oid' => $orderId]
        );
    }

    // 3. ステータス履歴追加
    execute(
        'INSERT INTO order_status_history (order_id, status, changed_by, memo)
         VALUES (:order_id, :status, :changed_by, :memo)',
        [
            ':order_id'   => $orderId,
            ':status'     => $newStatus,
            ':changed_by' => $user['name'],
            ':memo'       => $memo,
        ]
    );

    // 4. budgets.actual_amount 反映 (納品月ベース)
    //    - 'order'                    : 加算なし（発注済段階では予算消費しない）
    //    - 'delivery-done'/'repair-done' (status=3) : estimate_amount を加算
    //    - 'complete' (status=4)      : final_amount - estimate_amount の差分を加算
    //    計上月: 備品/部品=actual_delivery_date, 修理=repair_completed_date
    $budgetDelta = 0;
    $budgetKey   = null;

    if ($action === 'delivery-done' || $action === 'repair-done') {
        $afterRow = getOne(
            'SELECT estimate_amount, actual_delivery_date FROM orders WHERE id = :id',
            [':id' => $orderId]
        );
        $budgetDelta = (int)($afterRow['estimate_amount'] ?? 0);
        if ($budgetDelta > 0) {
            $orderForBudget = array_merge($order, [
                'actual_delivery_date' => $afterRow['actual_delivery_date'],
            ]);
            if (applyBudgetActualDeltaByDelivery($orderForBudget, $budgetDelta)) {
                $budgetKey = resolveBudgetKeyByDelivery($orderForBudget);
            } else {
                // 納品日が無いまま status=3 になるケースは通常無いが、保険として記録
                error_log(sprintf(
                    'budget: delivery date missing for order %s on %s — actual_amount not updated',
                    $orderId, $action
                ));
            }
        }
    } elseif ($action === 'complete') {
        $afterFinal = getOne(
            'SELECT final_amount, estimate_amount, actual_delivery_date FROM orders WHERE id = :id',
            [':id' => $orderId]
        );
        $finalAmt    = (int)($afterFinal['final_amount'] ?? 0);
        $estimateAmt = (int)($afterFinal['estimate_amount'] ?? 0);
        $budgetDelta = $finalAmt - $estimateAmt;
        if ($budgetDelta !== 0) {
            $orderForBudget = array_merge($order, [
                'actual_delivery_date' => $afterFinal['actual_delivery_date'],
            ]);
            if (applyBudgetActualDeltaByDelivery($orderForBudget, $budgetDelta)) {
                $budgetKey = resolveBudgetKeyByDelivery($orderForBudget);
            } else {
                error_log(sprintf(
                    'budget: delivery date missing for order %s on complete — final/estimate diff not applied',
                    $orderId
                ));
            }
        }
    }

    commit();
} catch (Throwable $e) {
    rollback();
    error_log('Status change error: ' . $e->getMessage());
    if ($e instanceof InvalidArgumentException) {
        jsonError($e->getMessage(), 400);
    }
    jsonError('ステータス変更に失敗しました', 500);
}

// --- 更新後のデータ返却 ---
$updated = getOne('SELECT * FROM orders WHERE id = :id', [':id' => $orderId]);

// 予算超過のマネージャー通知は「店舗の備品発注時（status=0）の仮計上クロス」に一本化したため、
// 納品/完了時の確定メールは送らない（api/orders/create.php 参照）。
jsonResponse([
    'success'  => true,
    'order_id' => $orderId,
    'status'   => (int)$updated['status'],
]);
