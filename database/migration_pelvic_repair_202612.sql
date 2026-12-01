-- ============================================================
-- 骨盤底筋チェア修理依頼の追加（2026-12-15 公開予定）
-- 2026-11-25
-- ============================================================
-- 既存データを変更しない追加のみのマイグレーション。
--   1) orders.type ENUM に 'pelvic-repair' を末尾追加（既存値の並び・意味は不変）
--   2) users.role ENUM に 'partner' / 'partner_view' を末尾追加
--        partner      … フロムナウ様（骨盤底筋チェア修理のステータス更新ができる）
--        partner_view … NTJ様など（骨盤底筋チェア修理の閲覧のみ）
--   3) 骨盤底筋チェア修理の詳細テーブルを新設
--      対応不可日時/曜日は既存の order_repair_unavail_dates / _days を流用
--      （order_id 参照で type 非依存のため）
--   発注番号 prefix: 'PCR'（config.php の ORDER_PREFIX_PELVIC_REPAIR）
--
-- 適用前に必ず DB をバックアップすること。schema.sql は流さない。
-- ============================================================

-- 1) orders.type ENUM を拡張（末尾追加のみ）
ALTER TABLE orders
  MODIFY COLUMN type ENUM('repair','equipment','parts','seat-replacement','club-replacement','chair-equipment','chair-repair','pelvic-repair') NOT NULL COMMENT '発注種別';

-- 2) users.role ENUM を拡張（末尾追加のみ・既定値 shop は不変）
ALTER TABLE users
  MODIFY COLUMN role ENUM('shop','admin','system','zone','area','partner','partner_view') NOT NULL DEFAULT 'shop' COMMENT 'shop=店舗 / admin=商品部 / system=システム管理者 / zone=ゾーンマネージャー / area=エリアマネージャー / partner=修理パートナー(更新可) / partner_view=修理パートナー(閲覧のみ)';

-- 3) 骨盤底筋チェア修理の詳細テーブル
CREATE TABLE IF NOT EXISTS order_pelvic_repair_details (
  order_id              VARCHAR(30)  NOT NULL COMMENT '発注番号（PCR-...）',
  serial_no             VARCHAR(50)  NOT NULL COMMENT 'シリアルナンバー',
  issue                 TEXT         NOT NULL COMMENT '不具合内容',
  confirmed             TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '「トラブルの症状と確認事項」確認済み',
  repair_schedule_date  DATE         NULL     COMMENT '修理予定日（修理手配時に入力）',
  repair_completed_date DATE         NULL     COMMENT '修理完了日（完了時に入力）',
  created_at            DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at            DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (order_id),
  CONSTRAINT fk_pelvic_repair_details_order FOREIGN KEY (order_id) REFERENCES orders(id)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  COMMENT='骨盤底筋チェア修理依頼詳細';
