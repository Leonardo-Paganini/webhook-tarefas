# 🤖 Webhook Server — WhatsApp Bot Tarefas

Servidor Node.js que recebe mensagens do WhatsApp via Evolution API,
interpreta com Claude AI e registra tarefas no Supabase.

## Deploy no Railway

### 1. Suba o código para o GitHub

Crie um repositório no GitHub e suba os 3 arquivos:
- server.js
- package.json  
- nixpacks.toml

### 2. No Railway — New Project → Deploy from GitHub Repo

Selecione o repositório que você criou.

### 3. Configure as variáveis de ambiente (Variables):

| Variável | Valor |
|---|---|
| `SUPABASE_URL` | https://xxxx.supabase.co |
| `SUPABASE_KEY` | sua anon key |
| `CLAUDE_API_KEY` | sk-ant-... (opcional) |
| `EVO_URL` | https://evolution-api-production-3493.up.railway.app |
| `EVO_API_KEY` | dfedd04bcc0023fe... |
| `EVO_INSTANCE` | tarefas-bot |

### 4. Copie a URL pública gerada pelo Railway

Algo como: https://webhook-tarefas-xxxx.up.railway.app

### 5. Configure o webhook na Evolution API

Na interface da Evolution API:
- Events → Webhook
- Enabled: ON
- URL: https://webhook-tarefas-xxxx.up.railway.app/webhook/whatsapp
- Clique em Save

## Testando

Acesse a URL raiz para ver o status:
https://webhook-tarefas-xxxx.up.railway.app/

Deve retornar:
```json
{
  "status": "ok",
  "service": "WhatsApp Bot — Tarefas",
  "supabase": true,
  "claude": true,
  "evolution": true
}
```
