ALTER TABLE trades ADD COLUMN fx_policy TEXT CHECK (fx_policy IN ('topup', 'overdraft', 'funding'));
