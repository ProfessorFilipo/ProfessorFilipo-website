# Corretor de grades — especificação técnica

Correção automática das grades de resposta das provas, a partir de fotos
tiradas pelo professor, e publicação do gabarito para os alunos depois do
término da prova, pelo mesmo QR code impresso na folha.

Esta é a **fase A**: login do professor, provas guardadas no servidor e
liberação do gabarito. As notas continuam guardadas só no aparelho do
professor, com exportação em CSV. A **fase B** (sincronizar as notas entre
aparelhos) está prevista, mas não implementada.

## Decisões

| Decisão | Escolha |
|---|---|
| Onde a leitura das folhas acontece | No navegador do professor. Fotos não vão ao servidor. |
| Prova recém-enviada | Começa **não liberada**, até o professor definir um horário |
| O que o aluno vê | Só a letra de cada item e as questões anuladas. Nunca pesos nem notas. |
| Duração do login | 7 dias por aparelho; o botão **Sair** encerra antes |
| Captcha | Cloudflare Turnstile no login do professor e na consulta do aluno |
| Endereços | `/gabaritos/` (aluno) e `/gabaritos/corretor/` (professor) |
| Organização do backend | Tudo em um pacote isolado: `backend/app/gabaritos/` |

## Páginas

| Endereço | Arquivos | Quem usa |
|---|---|---|
| `/gabaritos/?codcred=…&turma=…&data=…&professor=…&id=…` | `frontend/gabaritos/index.html`, `aluno.js` | Aluno, pelo QR da folha |
| `/gabaritos/corretor/` | `frontend/gabaritos/corretor/index.html`, `corretor.js`, `omr-core.js` | Professor |
| — | `frontend/gabaritos/vendor/jsQR.js` (obrigatório) e `zxing.min.js` (opcional) | Leitura do QR, servida pelo próprio site. Baixar de `https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js` e `https://cdn.jsdelivr.net/npm/@zxing/library@0.20.0/umd/index.min.js`. |

As duas páginas têm `noindex` e ficam fora do `sitemap.xml` (o
`scripts/generate-seo.py` só processa os `.html` da raiz de `frontend/`).

Cada página declara uma política de segurança de conteúdo (CSP) por
`<meta http-equiv>`: scripts só do próprio site e do Turnstile
(`challenges.cloudflare.com`), sem `eval` e sem scripts embutidos no HTML
(por isso todo o JavaScript fica em arquivos `.js`), e conexões só com a API
e o Turnstile. As
bibliotecas de QR são servidas pelo próprio site, e não por um CDN, porque a
página do corretor guarda o token de login.

## Banco (Neon)

Duas tabelas novas, criadas por `database/2026-12-corretor-grades.sql`
(também acrescentado ao fim de `database/schema.sql`). Só acréscimos: nenhuma
tabela existente muda. O login usa a tabela `admin_users`, que já existia.

**`admin_sessions`** — uma linha por login.

| Coluna | Tipo | Observação |
|---|---|---|
| `id` | `SERIAL` | |
| `admin_user_id` | `INT` → `admin_users.id` | `ON DELETE CASCADE` |
| `token_hash` | `CHAR(64)` único | SHA-256 do token. O token em si nunca é gravado. |
| `created_at`, `expires_at`, `revoked_at` | `TIMESTAMPTZ` | `revoked_at` preenchido pelo **Sair** |

**`provas_gabarito`** — uma linha por prova.

| Coluna | Tipo | Observação |
|---|---|---|
| `id` | `VARCHAR(80)` | O campo `documento` do JSON (ex.: `PSSISOP2026II`) |
| `codcred`, `turma`, `data_prova` | `VARCHAR` | Copiados de `qr.parametros`, para listar e agrupar |
| `config` | `JSONB` | O JSON da grade, inteiro (coordenadas, gabarito, pesos) |
| `ajustes` | `JSONB` | Gabarito alterado depois do envio: `{"item": "B"}` ou `{"item": "#"}` para anulada |
| `liberacao_em` | `TIMESTAMPTZ` | A partir de quando o aluno vê o gabarito. `NULL` = não liberado. |
| `created_by` | `INT` → `admin_users.id` | |
| `created_at`, `updated_at` | `TIMESTAMPTZ` | `updated_at` pelo gatilho `set_updated_at()` |

## API

Todas as rotas ficam sob `/gabaritos`, no mesmo serviço do Cloud Run. As rotas
do professor exigem o cabeçalho `Authorization: Bearer <token>`. O token vai
no cabeçalho, e não num cookie, porque a API está no domínio `run.app`,
diferente de `filipomor.com`, e navegadores como o Safari bloqueiam cookies
entre domínios.

| Método e rota | Acesso | Limite por IP | O que faz |
|---|---|---|---|
| `POST /gabaritos/login` | Público + captcha | 5/min | Usuário (ou e-mail) e senha → token válido por 7 dias |
| `POST /gabaritos/logout` | Professor | — | Revoga a sessão atual |
| `GET /gabaritos/eu` | Professor | — | Confere se o token ainda vale |
| `GET /gabaritos/provas` | Professor | — | Todas as provas, com `config`, `ajustes` e `liberacao_em` |
| `PUT /gabaritos/provas/{id}` | Professor | — | Envia ou substitui o JSON de uma prova (até 256 KB) |
| `PATCH /gabaritos/provas/{id}` | Professor | — | Altera `ajustes` e/ou `liberacao_em` |
| `DELETE /gabaritos/provas/{id}` | Professor | — | Remove a prova |
| `POST /gabaritos/publico/{id}` | Público + captcha | 120/min | Situação da prova; o gabarito só depois de `liberacao_em` |

Regras:

- **Liberação:** `liberado = liberacao_em is not None and agora >= liberacao_em`,
  com o relógio do servidor (UTC). Antes disso a resposta pública não traz o
  campo `gabarito` preenchido, nem qualquer letra.
- **Reenvio de JSON:** substitui `config` e mantém `liberacao_em`. Os
  `ajustes` são mantidos só para itens e letras que ainda existem.
- **Validação do JSON:** `documento` igual ao `{id}` da rota; `answers.bubbles`
  não vazio; `gabarito` com uma letra válida para cada item; `fiducials`
  presente. O `{id}` aceita letras, números, `_`, `.` e `-` (até 80).
- **Limite de 120/min na rota pública:** a turma inteira costuma sair pela
  mesma rede Wi-Fi, com o mesmo IP. O captcha é o filtro contra robôs.

## Login

- **Senha:** hash `scrypt` da biblioteca padrão do Python (n = 2¹⁴, r = 8,
  p = 1, sal de 16 bytes), no formato `scrypt$16384$8$1$<sal>$<hash>`. Sem
  dependência nova.
- **Criação do usuário:** só pela linha de comando, rodada pelo professor na
  própria máquina, a partir de `backend/`:
  `python -m app.gabaritos.cli criar-professor --usuario <nome> --email <e-mail>`.
  Não existe cadastro pela web. O mesmo comando com `--redefinir` troca a
  senha e encerra as sessões abertas.
- **Usuário inexistente:** a verificação de senha roda do mesmo jeito, com
  um hash fictício, para o tempo de resposta não revelar quais usuários
  existem.

## Captcha (Cloudflare Turnstile)

- Reaproveita o widget já usado no formulário de contato: a mesma chave
  pública e o mesmo `TURNSTILE_SECRET_KEY` no backend. O código do formulário
  de contato não foi alterado; a verificação das páginas novas fica em
  `app/gabaritos/captcha.py`.
- Cada página declara uma ação (`gabaritos-login` ou `gabaritos-aluno`), e o
  backend confere que o token veio da ação certa. Assim, um token gerado em
  outra página do site não serve aqui.
- **Desenvolvimento local:** em `localhost`, as páginas usam a chave pública de
  teste do Cloudflare (`1x00000000000000000000AA`), e o `backend/.env` usa a
  chave secreta de teste (`1x0000000000000000000000000000000AA`). As duas
  sempre aprovam. Com a chave secreta de teste, o backend não confere a ação,
  porque o Cloudflare não a devolve nesse modo.
- Sem `TURNSTILE_SECRET_KEY` configurado, o captcha sempre falha (o backend
  não libera nada por engano).

## Corretor (professor)

- Abre na tela de login. Depois do login, baixa as provas da API e guarda uma
  cópia no aparelho, para corrigir mesmo sem rede na sala.
- **Sair** revoga a sessão no servidor e apaga do aparelho o token e a cópia
  dos gabaritos. As notas lidas continuam no aparelho.
- Se a API responder 401 (sessão vencida ou revogada), volta para o login.
- Aba **Provas**: enviar JSON (vai direto ao servidor), ajustar ou anular
  questões, e definir **Liberar gabarito em** (data e hora de Brasília), com
  os atalhos **Liberar agora** e **Ocultar**.
- A leitura das folhas é a mesma da versão anterior (`omr-core.js`):
  marcadores dos cantos, QR, desenho da grade, bolhas e matrícula.

## Aluno

A página lê o `id` da URL, roda o captcha e consulta
`POST /gabaritos/publico/{id}`. Mostra uma de quatro situações: gabarito
publicado (tabela item → resposta, com as anuladas indicadas), ainda não
publicado (com o horário, se definido), prova não encontrada, ou erro de
conexão ou captcha (com botão para tentar de novo).

## Testes

`backend/tests/test_gabaritos.py`, com pytest e SQLite em memória (o
captcha é simulado). Rodam sem banco real e sem as bibliotecas do WeasyPrint:

```powershell
cd backend
python -m pip install -r requirements-dev.txt
python -m pytest
```

Cobrem: hash de senha; login certo, errado, com captcha inválido e o limite
de tentativas; rotas do professor sem token, com token inválido, vencido e
revogado; envio, validação, ajuste e remoção de provas; a rota pública antes
da liberação, depois dela, sem horário e com prova inexistente.

## Publicação

1. Rodar `database/2026-12-corretor-grades.sql` no SQL Editor do Neon.
2. Criar o usuário do professor com o comando da seção **Login**.
3. Conferir que `CORS_ALLOWED_ORIGINS`, no `env-vars.yaml` de produção,
   inclui `https://filipomor.com`.
4. Deploy do backend (ver [Deployment Guide](./03-deployment-guide.md)).
5. `git push` (o frontend publica sozinho).
6. Testar como professor e, numa janela anônima, como aluno.

## Fase B (prevista)

Tabela `resultados_grade` (matrícula, respostas, situação, data; sem fotos),
rotas de sincronização e envio das notas pelo corretor quando houver rede.
Os dados ficam no Neon em `sa-east-1` (São Paulo), com exclusão por turma
ao fim do semestre.
