<?php declare(strict_types=1);

/**
 * 快活システム - 一括ステータス変更API
 *
 * POST /api/orders/bulk-status.php
 * リクエスト:
 *   { "order_ids": [...], "action": "order|to-delivering|complete", "memo": "..." }
 */

require_once __DIR__ . '/../../includes/auth.php';
require_once __DIR__ . '/../../includes/db.php';
require_once __DIR__ . '/../../includes/functions.php';
require_once __DIR__ . '/../../includes/budget.php';

requireLogin();
requireMethod('POST');

$user = getCurrentUser();

// --- 管理者のみ ---
if ($user['role'] !== 'admin') {
    jsonError('権限がありません', 403);
}

$input = getJsonInput();

$orderIds = $input['order_ids'] ?? [];
$action   = trim($input['action'] ?? '');
$memo     = $input['memo'] ?? '';

if (empty($orderIds) || !is_array($orderIds)) {
    jsonError('発注番号が指定されていません');
}

$validActions = ['order', 'to-delivering', 'complete'];
if (!in_array($action, $validActions, true)) {
    jsonError('不正なアクションです');
}

// --- アクションに応じた必要ステータス ---
$requiredStatus = match ($action) {
    'order'          => 0,
    'to-delivering'  => 1,
    'complete'       => 3,
};
$newStatus = match ($action) {
    'order'          => 1,
    'to-delivering'  => 2,
    'complete'       => 4,
};

// --- 対象発注を取得 ---
$placeholders = implode(',', array_map(fn($i) => ':oid' . $i, array_keys($orderIds)));
$idParams = [];
foreach ($orderIds as $i => $oid) {
    $idParams[':oid' . $i] = $oid;
}

$orders = query(
    "SELECT * FROM orders WHERE id IN ({$placeholders})",
    $idParams
);

$processed = [];
$skipped   = [];

try {
    beginTransaction();

    foreach ($orders as $order) {
        $orderId     = $order['id'];
        $orderType   = $order['type'];
        $orderStatus = (int)$order['status'];

        // 取消済みはスキップ
        if ($order['cancelled_at'] !== null) {
            $skipped[] = $orderId;
            continue;
        }

        // ステータスが一致しない場合はスキップ
        if ($orderStatus !== $requiredStatus) {
            $skipped[] = $orderId;
            continue;
        }

        // 骨盤底筋チェア修理はフロムナウ様が個別に更新するため一括変更の対象外
        if ($orderType === 'pelvic-repair') {
            $skipped[] = $orderId;
            continue;
        }

        // to-delivering は全種別対応（備品も商品部の手動運用に変更）
        // シート交換は「見積依頼済→修理待ち」で見積金額を入力するため、未入力のものは個別操作が必要
        if ($action === 'to-delivering' && $orderType === 'seat-replacement' && $order['estimate_amount'] === null) {
            $skipped[] = $orderId;
            continue;
        }

        $updateCols = ['status = :new_status'];
        $updateVals = [':new_status' => $newStatus, ':order_id' => $orderId];

        if ($action === 'order') {
            // 備品（チェア備品含む）の場合、明細から見積金額を自動計算
            if (isEquipmentLikeType($orderType)) {
                $itemsTotal = getOne(
                    'SELECT SUM(price * qty) AS total FROM order_equipment_items WHERE order_id = :oid',
                    [':oid' => $orderId]
                );
                $estimateAmount = (int)($itemsTotal['total'] ?? 0);
                $updateCols[] = 'estimate_amount = :estimate_amount';
                $updateVals[':estimate_amount'] = $estimateAmount;
            }
        } elseif ($action === 'complete') {
            // 代替ゴルフは店舗の完了報告（返送日・返送チェック）が必須のため一括完了の対象外
            if ($orderType === 'club-replacement') {
                $skipped[] = $orderId;
                continue;
            }
            // 最終金額未設定の場合、見積金額を適用
            if ($order['final_amount'] === null) {
                if (isRepairLikeType($orderType) || $orderType === 'parts') {
                    // 修理・シート交換・部品は個別で final_amount 必須なのでスキップ
                    $skipped[] = $orderId;
                    continue;
                }
                // 備品のみ見積額を最終額に適用
                $updateCols[] = 'final_amount = estimate_amount';
            }
        }

        // orders更新
        $updateSql = 'UPDATE orders SET ' . implode(', ', $updateCols) . ' WHERE id = :order_id';
        execute($updateSql, $updateVals);

        // ステータス履歴追加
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

        // budgets.actual_amount 反映 (納品月ベース)
        //  - 'order'/'to-delivering' : 加算なし
        //  - 'complete' (status=4)   : final_amount - estimate_amount の差分
        //    計上月: 備品/部品=actual_delivery_date, 修理=repair_completed_date
        $budgetDelta = 0;
        $budgetKey   = null;
        if ($action === 'complete') {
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
                        'bulk: delivery date missing for order %s on complete — final/estimate diff not applied',
                        $orderId
                    ));
                }
            }
        }

        $processed[] = $orderId;
    }

    commit();
} catch (Throwable $e) {
    rollback();
    error_log('Bulk status change error: ' . $e->getMessage());
    jsonError('一括ステータス変更に失敗しました', 500);
}

// 予算超過のマネージャー通知は「店舗の備品発注時（status=0）の仮計上クロス」に一本化したため、
// 納品/完了時の確定メールは送らない（api/orders/create.php 参照）。
jsonResponse([
    'success'   => true,
    'processed' => $processed,
    'skipped'   => $skipped,
]);
