-- The statutory seat is independent of postal addresses. Do not infer it.
ALTER TABLE company_details ADD COLUMN registered_office TEXT NOT NULL DEFAULT '';
