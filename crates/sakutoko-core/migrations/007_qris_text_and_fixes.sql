-- SakuToko Core Schema v7
-- Separate Payment QRIS fallback text (`qris_text`) from Receipt Footer QR text (`receipt_qr_text`)

ALTER TABLE store_profile ADD COLUMN qris_text TEXT NOT NULL DEFAULT '';

UPDATE store_profile
SET qris_text = receipt_qr_text
WHERE qris_text = ''
  AND receipt_qr_text LIKE '000201%';
