-- 00004_simplify_plan_items.sql
-- Procedures are now Name + Price only (no quantity, no discount).
--
-- What this does and why it is safe:
--   * The quantity / unit_price / discount_pct / subtotal COLUMNS are kept
--     untouched (no destructive schema change, no broken clients).
--   * Existing rows that used quantity != 1 or discount != 0 are folded into
--     plain prices: unit_price is set to the row's subtotal (the exact amount
--     that was charged), quantity back to 1, discount back to 0.
--   * Because plan TOTAL = SUM(subtotal) and each row keeps its subtotal
--     value as its new unit_price, every plan total is BIT-IDENTICAL after
--     this migration.
--   * The API normalizes all future writes the same way.
-- Idempotent: re-running matches zero rows.
UPDATE public.treatment_plan_items
SET unit_price = subtotal,
    quantity = 1,
    discount_pct = 0
WHERE quantity <> 1 OR discount_pct <> 0;
