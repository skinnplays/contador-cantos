-- Banco dos divulgadores (Cloudflare D1). Criar/atualizar:
--   npx wrangler d1 execute contador-strike --remote --file=schema.sql
-- Pode rodar de novo sem perder nada (só cria o que falta).

-- quem divulga: o cupom é o nome do divulgador (ex.: ARQUEIRO)
CREATE TABLE IF NOT EXISTS parceiros (
  cupom TEXT PRIMARY KEY,
  nome TEXT NOT NULL,
  comissao REAL NOT NULL DEFAULT 0,      -- porcentagem sobre cada venda (ex.: 30 = 30%)
  desconto REAL NOT NULL DEFAULT 0,      -- % de desconto do cupom nos planos Pro (0 = sem desconto)
  senha_hash TEXT,                       -- PBKDF2, nunca a senha
  senha_sal TEXT,
  senha_cifrada TEXT,                    -- cópia AES-GCM da senha que o DONO definiu (só o admin abre); NULL se ele trocou
  -- banco criado antes desta coluna: ALTER TABLE parceiros ADD COLUMN senha_cifrada TEXT;
  ativo INTEGER NOT NULL DEFAULT 1,
  criado TEXT NOT NULL
);

-- nomes antigos de cupons renomeados: links e cupons já divulgados continuam valendo para a mesma pessoa
CREATE TABLE IF NOT EXISTS cupons_antigos (
  antigo TEXT PRIMARY KEY,
  cupom TEXT NOT NULL                    -- nome atual (parceiros.cupom)
);

-- planos à venda (Strike Pro). Só guarda o que o dono mudou no admin; o resto vem do worker.js.
CREATE TABLE IF NOT EXISTS planos (
  id TEXT PRIMARY KEY,                   -- video | pacote | pro180 | pro365 | criatorio
  nome TEXT NOT NULL,
  preco REAL NOT NULL,
  dias INTEGER NOT NULL,                 -- 0 = vídeo avulso
  aparelhos INTEGER NOT NULL,            -- celulares por código
  ativo INTEGER NOT NULL DEFAULT 0,      -- 1 = à venda no app
  atualizado TEXT NOT NULL
);

-- quem abriu o link do divulgador: 1 por celular por dia (aparelho = código aleatório, com hash)
CREATE TABLE IF NOT EXISTS cliques (
  cupom TEXT NOT NULL,
  aparelho TEXT NOT NULL,
  dia TEXT NOT NULL,                     -- AAAA-MM-DD (horário de Brasília)
  PRIMARY KEY (cupom, aparelho, dia)
);

-- celulares únicos que usam o app: 1 linha por celular (código aleatório, embaralhado com hash)
CREATE TABLE IF NOT EXISTS aparelhos (
  aparelho TEXT PRIMARY KEY,
  sistema TEXT NOT NULL,                 -- android | iphone | outro
  instalado INTEGER NOT NULL DEFAULT 0,  -- 1 = já abriu pelo app instalado
  primeiro TEXT NOT NULL,                -- AAAA-MM-DD (horário de Brasília)
  ultimo TEXT NOT NULL,
  dias INTEGER NOT NULL DEFAULT 1        -- em quantos dias diferentes usou
);

-- quantos celulares únicos usaram o app em cada dia (só totais, sem dizer quais)
CREATE TABLE IF NOT EXISTS uso_dia (
  dia TEXT PRIMARY KEY,
  unicos INTEGER NOT NULL,
  novos INTEGER NOT NULL
);

-- cada Pix pago (com divulgador ou não; a comissão é guardada no momento da venda)
CREATE TABLE IF NOT EXISTS vendas (
  pagamento TEXT PRIMARY KEY,            -- id do pagamento no Mercado Pago
  cupom TEXT NOT NULL,                   -- '' = venda sem divulgador
  produto TEXT NOT NULL,                 -- id do plano (video | pacote | pro180 | pro365 | criatorio)
  valor REAL NOT NULL,
  comissao_pct REAL NOT NULL,
  comissao_valor REAL NOT NULL,
  origem TEXT NOT NULL,                  -- cupom | link (só abriu o link) | direta (sem divulgador)
  em TEXT NOT NULL,                      -- ISO, horário do pagamento
  dia TEXT NOT NULL,                     -- AAAA-MM-DD (horário de Brasília)
  estornado TEXT                         -- ISO de quando o Mercado Pago avisou o estorno/contestação; NULL = vale
  -- banco criado antes desta coluna: ALTER TABLE vendas ADD COLUMN estornado TEXT;
);
CREATE INDEX IF NOT EXISTS vendas_cupom_dia ON vendas (cupom, dia);
CREATE INDEX IF NOT EXISTS vendas_dia ON vendas (dia);

-- o que já foi pago ao divulgador
CREATE TABLE IF NOT EXISTS repasses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cupom TEXT NOT NULL,
  valor REAL NOT NULL,
  obs TEXT,
  em TEXT NOT NULL
);

-- códigos cortesia (grátis) que o dono gera no painel; o uso (celulares, vídeos) fica no KV PASSES
CREATE TABLE IF NOT EXISTS cortesias (
  codigo TEXT PRIMARY KEY,               -- STRIKE-XXXXXX
  obs TEXT NOT NULL,                     -- para quem é
  criado TEXT NOT NULL
);

-- histórico das rodas na nuvem (Strike Pro): a conta é o código STRIKE; cada roda é identificada
-- pela assinatura dela (tempo|cantos|1º canto|último canto), que não muda se o nome da ave for corrigido.
-- Apagar no celular deixa a roda marcada (apagada = 1), para não voltar dos outros celulares.
CREATE TABLE IF NOT EXISTS rodas (
  codigo TEXT NOT NULL,                  -- STRIKE-XXXXXX
  sig TEXT NOT NULL,                     -- assinatura da roda
  dados TEXT NOT NULL,                   -- a roda (JSON, como no celular); '' se apagada
  apagada INTEGER NOT NULL DEFAULT 0,
  atualizado INTEGER NOT NULL,           -- ms (relógio do servidor), para o celular baixar só o que mudou
  PRIMARY KEY (codigo, sig)
);
CREATE INDEX IF NOT EXISTS rodas_codigo_atualizado ON rodas (codigo, atualizado, sig);

-- um código Strike por pagamento: a primeira consulta grava, as outras ao mesmo tempo leem o mesmo código
CREATE TABLE IF NOT EXISTS codigo_pix (
  pagamento TEXT PRIMARY KEY,            -- id do pagamento no Mercado Pago
  codigo TEXT NOT NULL,                  -- STRIKE-XXXXXXXXXX
  criado TEXT NOT NULL
);

-- celulares (tipo 'ap') e vídeos (tipo 'video') de cada código: o limite é conferido e gravado
-- numa operação só, então pedidos ao mesmo tempo não passam do limite
CREATE TABLE IF NOT EXISTS passe_uso (
  codigo TEXT NOT NULL,
  tipo TEXT NOT NULL,                    -- ap | video
  valor TEXT NOT NULL,                   -- id do celular ou do vídeo
  PRIMARY KEY (codigo, tipo, valor)
);

-- códigos cancelados (estorno, contestação ou pelo dono). Fica fora do passe no KV, que as rotas do app
-- regravam inteiro: uma regravação com uma cópia antiga não desfaz mais o cancelamento
CREATE TABLE IF NOT EXISTS codigo_cancelado (
  codigo TEXT PRIMARY KEY,
  em TEXT NOT NULL,                      -- ISO
  motivo TEXT NOT NULL
);

-- tentativas erradas (senha do divulgador, códigos inexistentes) por hora: soma atômica, então pedidos
-- ao mesmo tempo contam todos
CREATE TABLE IF NOT EXISTS tentativas (
  chave TEXT PRIMARY KEY,                -- login:CUPOM:hora[:rede] | senha:CUPOM:hora[:rede] | erro-codigo:hora:rede
  n INTEGER NOT NULL,
  expira INTEGER NOT NULL                -- ms: depois disso a linha pode ser apagada
);

-- renovações: cada Pix que soma dias num código que já existe. A validade do código é calculada a partir
-- daqui (um registro por pagamento, então nunca soma duas vezes); o estornado deixa de contar.
CREATE TABLE IF NOT EXISTS renovacao (
  pagamento TEXT PRIMARY KEY,            -- id do pagamento no Mercado Pago
  codigo TEXT NOT NULL,                  -- código renovado; '' = não deu para renovar (virou código novo)
  dias INTEGER NOT NULL,                 -- 0 = só marca o estorno da compra original
  pago_em INTEGER NOT NULL,              -- ms
  estornado TEXT
);
CREATE INDEX IF NOT EXISTS renovacao_codigo ON renovacao (codigo);
