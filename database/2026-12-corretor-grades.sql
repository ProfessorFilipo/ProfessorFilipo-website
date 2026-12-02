-- ============================================================
-- Corretor de grades (fase A) — 2 tabelas novas.
-- Só acréscimos: nenhuma tabela existente é alterada.
-- Pode ser rodado mais de uma vez sem efeito colateral.
-- Rodar no SQL Editor do Neon. Também está no fim de schema.sql.
-- Ver docs/corretor-grades-especificacao-tecnica.md
-- ============================================================

-- ------------------------------------------------------------
-- admin_sessions — sessões de login do professor (corretor de grades)
-- Só o SHA-256 do token é gravado; o token em si fica no navegador.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS admin_sessions (
    id SERIAL PRIMARY KEY,
    admin_user_id INT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
    token_hash CHAR(64) NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_user ON admin_sessions(admin_user_id);

-- ------------------------------------------------------------
-- provas_gabarito — JSON da grade de cada prova e horário de liberação
-- liberacao_em NULL = gabarito não liberado para os alunos
-- ajustes: {"item": "B"} troca a resposta; {"item": "#"} anula a questão
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS provas_gabarito (
    id VARCHAR(80) PRIMARY KEY,
    codcred VARCHAR(30),
    turma VARCHAR(30),
    data_prova VARCHAR(10),
    config JSONB NOT NULL,
    ajustes JSONB NOT NULL DEFAULT '{}'::jsonb,
    liberacao_em TIMESTAMPTZ,
    created_by INT REFERENCES admin_users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
DROP TRIGGER IF EXISTS trg_provas_gabarito_updated_at ON provas_gabarito;
CREATE TRIGGER trg_provas_gabarito_updated_at BEFORE UPDATE ON provas_gabarito
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
