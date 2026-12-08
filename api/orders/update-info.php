<?php declare(strict_types=1);

/**
 * 快活システム - 発注対応情報編集API
 *
 * POST /api/orders/update-info.php
 * リクエスト:
 *   { "order_id": "REP-S01-20260301-0001", "estimate_amount": 35000, ... }
 *
 * 備品発注は items[{id, price}] で明細の単価を編集できる。
 * 単価編集時の再計算先はステータスで分岐:
 *   - 発注済(1)〜納品済(3): orders.estimate_amount = Σ(price × qty)
 *   - 完了(4):              orders.final_amount    = Σ(price × qty)（実績。0円許容）
 *
 * 予算実績の差分反映（納品月ベース）:
 *   - status=3 (納品済) 編集: estimate_amount の差分を加減算
 *   - status=4 (完了)   編集: final_amount   の差分を加減算
 *   - status<=2 編集: 予算未計上のため反映不要
 */

require_once __DIR__ . '/../../includes/auth.php';
require_once __DIR__ . '/../../includes/db.php';
require_once __DIR__ . '/../../includes/functions.php';
require_once __DIR__ . '/../../includes/budget.php';

requireLogin();
requireMethod('POST');

$user  = getCurrentUser();
$input = getJsonInput();

$orderId = trim($input['order_id'] ?? '');
if ($orderId === '') {
    jsonError('発注番号が指定されていません');
}

// --- 発注データ取得 ---
$order = getOne('SELECT * FROM orders WHERE id = :id', [':id' => $orderId]);
if ($order === null) {
    jsonError('発注が見つかりません', 404);
}
if ($order['cancelled_at'] !== null) {
    jsonError('取消された発注は編集できません', 400);
}

$currentStatus = (int)$order['status'];
$orderType     = $order['type'];

// --- 骨盤底筋チェア修理: フロムナウ様（partner）だけが日付とメモを編集できる（金額なし） ---
// 修理手配済(1): 修理予定日・メモ／完了(4): 修理完了日・メモ（完了後は修理予定日を変更しない・2026-12-03）
// 変更があればステータス履歴に「【修正】…」の行を追加して記録する（status は変えない。取消イベントと同じ方式）
if ($orderType === 'pelvic-repair') {
    if ($user['role'] !== 'partner') {
        jsonError('骨盤底筋チェア修理はフロムナウ様のみ編集できます', 403);
    }
    if (!in_array($currentStatus, [1, 4], true)) {
        jsonError('修理手配済・完了の修理依頼のみ編集できます');
    }
    $cur = getOne(
        'SELECT repair_schedule_date, repair_completed_date FROM order_pelvic_repair_details WHERE order_id = :oid',
        [':oid' => $orderId]
    ) ?? ['repair_schedule_date' => null, 'repair_completed_date' => null];
    // メモの編集対象 = 修正記録以外の最新の履歴行
    $memoRow = getOne(
        "SELECT id, memo FROM order_status_history
          WHERE order_id = :oid AND (memo IS NULL OR memo NOT LIKE :fix)
          ORDER BY id DESC LIMIT 1",
        [':oid' => $orderId, ':fix' => PELVIC_FIX_MEMO_PREFIX . '%']
    );

    $pelvicUpdate = [];
    $pelvicVals   = [':oid' => $orderId];
    $changes      = [];
    if (array_key_exists('repair_schedule_date', $input)) {
        if ($currentStatus !== 1) {
            jsonError('完了後は修理予定日を変更できません');
        }
        if (!isValidDateString($input['repair_schedule_date'])) {
            jsonError('修理予定日を日付で入力してください');
        }
        if ((string)$cur['repair_schedule_date'] !== $input['repair_schedule_date']) {
            $pelvicUpdate[] = 'repair_schedule_date = :rsd';
            $pelvicVals[':rsd'] = $input['repair_schedule_date'];
            $changes[] = '修理予定日 ' . ($cur['repair_schedule_date'] ?: '—') . ' → ' . $input['repair_schedule_date'];
        }
    }
    if (array_key_exists('repair_completed_date', $input)) {
        if ($currentStatus !== 4 || !isValidDateString($input['repair_completed_date'])) {
            jsonError('修理完了日は完了後に日付で入力してください');
        }
        if ((string)$cur['repair_completed_date'] !== $input['repair_completed_date']) {
            $pelvicUpdate[] = 'repair_completed_date = :rcd';
            $pelvicVals[':rcd'] = $input['repair_completed_date'];
            $changes[] = '修理完了日 ' . ($cur['repair_completed_date'] ?: '—') . ' → ' . $input['repair_completed_date'];
        }
    }
    $memoChanged = isset($input['memo']) && $memoRow !== null
        && (string)$input['memo'] !== (string)($memoRow['memo'] ?? '');
    if ($memoChanged) {
        $changes[] = 'メモを変更';
    }
    try {
        beginTransaction();
        if (!empty($pelvicUpdate)) {
            execute(
                'UPDATE order_pelvic_repair_details SET ' . implode(', ', $pelvicUpdate) . ' WHERE order_id = :oid',
                $pelvicVals
            );
        }
        if ($memoChanged) {
            execute(
                'UPDATE order_status_history SET memo = :memo WHERE id = :id',
                [':memo' => (string)$input['memo'], ':id' => $memoRow['id']]
            );
        }
        if (!empty($changes)) {
            execute(
                'INSERT INTO order_status_history (order_id, status, changed_by, memo)
                 VALUES (:oid, :status, :by, :memo)',
                [
                    ':oid'    => $orderId,
                    ':status' => $currentStatus,
                    ':by'     => $user['name'],
                    ':memo'   => PELVIC_FIX_MEMO_PREFIX . implode('／', $changes),
                ]
            );
        }
        commit();
    } catch (Throwable $e) {
        rollback();
        error_log('Update info (pelvic) error: ' . $e->getMessage());
        jsonError('更新に失敗しました', 500);
    }
    jsonResponse(['success' => true, 'order_id' => $orderId]);
}

// シート交換は「見積依頼済(1)」の段階では見積金額を入力しない（修理待ちにする時に入力・2026-12 変更）
if ($orderType === 'seat-replacement' && $currentStatus === 1 && isset($input['estimate_amount'])) {
    jsonError('見積依頼済の段階では見積金額は入力できません。「修理待ちにする」で入力してください');
}
// 同じく作業予定日も「修理待ちにする」で入力する（検証20261201 シート交換 No.1/No.2）
if ($orderType === 'seat-replacement' && $currentStatus === 1
    && isset($input['repair_schedule_date']) && $input['repair_schedule_date'] !== '') {
    jsonError('見積依頼済の段階では作業予定日は入力できません。「修理待ちにする」で入力してください');
}
// 修理系の最終金額は「完了にする」で確定する。完了前の対応情報編集では受け付けない（同 No.3/No.4）
if (isRepairLikeType($orderType) && $currentStatus !== 4 && isset($input['final_amount'])) {
    jsonError('最終金額は「完了にする」で入力してください');
}

// --- 権限チェック ---
if (in_array($user['role'], ['admin', 'system'], true)) {
    // 管理者 / システム管理者: ステータス1以上（発注済以降）で編集可
    if ($currentStatus < 1) {
        jsonError('発注済以降の発注のみ編集できます');
    }
} elseif ($user['role'] === 'shop') {
    // 店舗: 自店の修理ライク発注、修理済(3)ステータスのみ、repair_completed_dateとmemoのみ
    if ($order['shop_code'] !== $user['shop_code']) {
        jsonError('自店の発注のみ編集できます', 403);
    }
    if (!isRepairLikeType($orderType)) {
        jsonError('修理・シート交換・チェア修理発注のみ編集できます', 403);
    }
    if ($currentStatus !== 3) {
        jsonError('修理済ステータスの発注のみ編集できます');
    }
} else {
    jsonError('権限がありません', 403);
}

// --- 金額バリデーション（見積金額は1以上／最終金額は0以上＝マイナスのみ不可） ---
if (isset($input['estimate_amount'])) {
    $input['estimate_amount'] = validateAmountInput($input['estimate_amount'], '見積金額', 1);
}
if (isset($input['final_amount'])) {
    // 0円は許容（業者都合などで結局納品されなかった場合の実績）。マイナスのみ不可。
    $input['final_amount'] = validateAmountInput($input['final_amount'], '最終金額', 0);
}

// --- 備品明細の単価編集バリデーション ---
// items: [{ id: 123, price: 2800 }, ...]
$itemsToUpdate = null;
if (isset($input['items']) && is_array($input['items'])) {
    if (!isEquipmentLikeType($orderType)) {
        jsonError('明細単価編集は備品発注のみ対応しています');
    }
    if (!in_array($user['role'], ['admin', 'system'], true)) {
        jsonError('明細単価編集は管理者のみ操作できます', 403);
    }
    if ($currentStatus < 1 || $currentStatus > 4) {
        jsonError('発注済〜完了の備品発注のみ単価を編集できます');
    }
    $itemsToUpdate = [];
    foreach ($input['items'] as $item) {
        $itemId = filter_var($item['id'] ?? null, FILTER_VALIDATE_INT);
        if ($itemId === false || $itemId === null || $itemId <= 0) {
            jsonError('明細IDが不正です');
        }
        $price = validateAmountInput($item['price'] ?? null, '単価', 0);
        $itemsToUpdate[] = ['id' => $itemId, 'price' => $price];
    }
}

// --- 予算差分計算用: 編集前の金額を記録 ---
$beforeEstimate = (int)($order['estimate_amount'] ?? 0);
$beforeFinal    = $order['final_amount'] !== null ? (int)$order['final_amount'] : null;

// --- 更新処理 ---
try {
    beginTransaction();

    if (in_array($user['role'], ['admin', 'system'], true)) {
        // 備品明細の単価更新（estimate_amount より先に処理し、最後に再計算で上書き）
        if ($itemsToUpdate !== null) {
            // 対象明細が本発注に属するかチェックして UPDATE
            foreach ($itemsToUpdate as $it) {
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
            // orders の金額を Σ(price × qty) で再計算。
            // 完了(4)後は実績である final_amount を、それ以前は estimate_amount を更新する。
            $sumRow = getOne(
                'SELECT COALESCE(SUM(price * qty), 0) AS total
                   FROM order_equipment_items WHERE order_id = :oid',
                [':oid' => $orderId]
            );
            $newSum = (int)$sumRow['total'];
            if ($newSum > AMOUNT_MAX) {
                throw new InvalidArgumentException('明細合計は' . number_format(AMOUNT_MAX) . '円以内になるよう単価を入力してください');
            }
            if ($currentStatus === 4) {
                // 完了後の編集 = 最終金額（実績）を明細合計で再計算。0円許容。
                $input['final_amount'] = $newSum;
            } else {
                // 発注済〜納品済 = 見積金額を明細合計で再計算（input['estimate_amount'] より優先）
                $input['estimate_amount'] = $newSum;
            }
        }

        // 管理者 / システム管理者: orders テーブルの各フィールドを更新
        $updateCols = [];
        $updateVals = [':order_id' => $orderId];

        if (isset($input['estimate_amount'])) {
            $updateCols[] = 'estimate_amount = :estimate_amount';
            $updateVals[':estimate_amount'] = (int)$input['estimate_amount'];
        }
        if (isset($input['delivery_date'])) {
            $updateCols[] = 'delivery_date = :delivery_date';
            $updateVals[':delivery_date'] = $input['delivery_date'] !== '' ? $input['delivery_date'] : null;
        }
        if (isset($input['final_amount'])) {
            $updateCols[] = 'final_amount = :final_amount';
            $updateVals[':final_amount'] = (int)$input['final_amount'];
        }
        if (isset($input['actual_delivery_date'])) {
            $updateCols[] = 'actual_delivery_date = :actual_delivery_date';
            $updateVals[':actual_delivery_date'] = $input['actual_delivery_date'] !== '' ? $input['actual_delivery_date'] : null;
        }

        if (!empty($updateCols)) {
            $updateSql = 'UPDATE orders SET ' . implode(', ', $updateCols) . ' WHERE id = :order_id';
            execute($updateSql, $updateVals);
        }

        // 修理ライク固有フィールド（修理 / シート交換）
        if (isRepairLikeType($orderType)) {
            $detailTable = getRepairLikeDetailTable($orderType);
            $repairUpdate = [];
            $repairVals   = [':oid' => $orderId];

            if (isset($input['repair_schedule_date'])) {
                $repairUpdate[] = 'repair_schedule_date = :rsd';
                $repairVals[':rsd'] = $input['repair_schedule_date'] !== '' ? $input['repair_schedule_date'] : null;
            }
            if (isset($input['repair_completed_date'])) {
                $repairUpdate[] = 'repair_completed_date = :rcd';
                $repairVals[':rcd'] = $input['repair_completed_date'] !== '' ? $input['repair_completed_date'] : null;
            }

            if (!empty($repairUpdate)) {
                execute(
                    "UPDATE {$detailTable} SET " . implode(', ', $repairUpdate) . ' WHERE order_id = :oid',
                    $repairVals
                );
            }
        }

        // memo更新（order_status_historyの最新レコードを更新）
        if (isset($input['memo'])) {
            $latestHistory = getOne(
                'SELECT id FROM order_status_history WHERE order_id = :oid ORDER BY id DESC LIMIT 1',
                [':oid' => $orderId]
            );
            if ($latestHistory !== null) {
                execute(
                    'UPDATE order_status_history SET memo = :memo WHERE id = :id',
                    [':memo' => $input['memo'], ':id' => $latestHistory['id']]
                );
            }
        }
    } else {
        // 店舗ユーザー: repair_completed_date と memo のみ（type に応じた詳細テーブルへ）
        if (isset($input['repair_completed_date'])) {
            $detailTable = getRepairLikeDetailTable($orderType);
            execute(
                "UPDATE {$detailTable} SET repair_completed_date = :rcd WHERE order_id = :oid",
                [
                    ':rcd' => $input['repair_completed_date'] !== '' ? $input['repair_completed_date'] : null,
                    ':oid' => $orderId,
                ]
            );
        }

        if (isset($input['memo'])) {
            $latestHistory = getOne(
                'SELECT id FROM order_status_history WHERE order_id = :oid ORDER BY id DESC LIMIT 1',
                [':oid' => $orderId]
            );
            if ($latestHistory !== null) {
                execute(
                    'UPDATE order_status_history SET memo = :memo WHERE id = :id',
                    [':memo' => $input['memo'], ':id' => $latestHistory['id']]
                );
            }
        }
    }

    // --- 予算実績の差分反映 (admin/system のみ、status 3 or 4) ---
    //  status=3: estimate_amount の前後差分を加算
    //  status=4: final_amount    の前後差分を加算
    //  計上月: 備品/部品=actual_delivery_date, 修理=repair_completed_date
    if (in_array($user['role'], ['admin', 'system'], true) && in_array($currentStatus, [3, 4], true)) {
        $after = getOne(
            'SELECT estimate_amount, final_amount, actual_delivery_date FROM orders WHERE id = :id',
            [':id' => $orderId]
        );
        $afterEstimate = (int)($after['estimate_amount'] ?? 0);
        $afterFinal    = $after['final_amount'] !== null ? (int)$after['final_amount'] : null;

        $budgetDelta = 0;
        if ($currentStatus === 3) {
            $budgetDelta = $afterEstimate - $beforeEstimate;
        } elseif ($currentStatus === 4 && $afterFinal !== null && $beforeFinal !== null) {
            $budgetDelta = $afterFinal - $beforeFinal;
        }

        if ($budgetDelta !== 0) {
            $orderForBudget = array_merge($order, [
                'actual_delivery_date' => $after['actual_delivery_date'],
            ]);
            $applied = applyBudgetActualDeltaByDelivery($orderForBudget, $budgetDelta);
            if (!$applied) {
                error_log(sprintf(
                    'update-info: delivery date missing for order %s — budget delta %d not applied',
                    $orderId, $budgetDelta
                ));
            }
        }
    }

    commit();
} catch (Throwable $e) {
    rollback();
    error_log('Update info error: ' . $e->getMessage());
    if ($e instanceof InvalidArgumentException) {
        jsonError($e->getMessage(), 400);
    }
    jsonError('更新に失敗しました', 500);
}

jsonResponse([
    'success'  => true,
    'order_id' => $orderId,
]);
