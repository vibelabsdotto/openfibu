-- Entfernte Module: Zeiterfassung (work_times) und Fahrtenbuch (trips)
-- sind ersatzlos gestrichen. Beide Tabellen waren unreferenziert
-- (keine eingehenden Fremdschlüssel) und werden physisch gedroppt.
DROP TABLE IF EXISTS work_times;
DROP TABLE IF EXISTS trips;
