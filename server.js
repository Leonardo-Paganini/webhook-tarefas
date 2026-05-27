const express = require('express');
const app = express();
app.use(express.json());

// ==================== CONFIGURAÇÕES ====================
const SUPABASE_URL     = process.env.SUPABASE_URL;
const SUPABASE_KEY     = process.env.SUPABASE_KEY;
const CLAUDE_API_KEY   = process.env.CLAUDE_API_KEY;
const EVO_URL          = process.env.EVO_URL;
const EVO_API_KEY      = process.env.EVO_API_KEY;
const EVO_INSTANCE     = process.env.EVO_INSTANCE || 'tarefas-bot';
const PORT             = process.env.PORT || 3000;

// ==================== SUPABASE ====================
async function supabaseQuery(table, method = 'GET', body = null, filter = '') {
  const url = `${SUPABASE_URL}/rest/v1/${table}?${filter}`;
  const opts = {
    method,
    headers: {
      'apikey': SUPABASE_KEY,
      'Authorization': `Bearer ${SUPABASE_KEY}`,
      'Content-Type': 'application/json',
      'Prefer': method === 'POST' ? 'return=representation' : ''
    }
  };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(url, opts);
  if (!res.ok) {
    const err = await res.text();
    console.error(`Supabase error [${method} ${table}]:`, err);
    return null;
  }
  return method === 'DELETE' ? true : res.json();
}

// ==================== CLAUDE API ====================
async function interpretarMensagem(mensagem, nomeColaborador) {
  if (!CLAUDE_API_KEY) {
    // Sem Claude API — extrai dados básicos
    return {
      titulo: mensagem.substring(0, 100),
      prioridade: 'media',
      data_limite: null
    };
  }

  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': CLAUDE_API_KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-20250514',
        max_tokens: 400,
        messages: [{
          role: 'user',
          content: `Você é um assistente que extrai tarefas de mensagens de colaboradores de uma empresa.
Colaborador: ${nomeColaborador}
Mensagem: "${mensagem}"

Retorne APENAS um JSON válido sem markdown com:
{
  "titulo": "título curto e objetivo da tarefa (máx 80 chars)",
  "prioridade": "baixa|media|alta|urgente",
  "data_limite": "YYYY-MM-DD ou null"
}

Exemplos de prioridade:
- urgente: "urgente", "hoje", "agora", "emergência"
- alta: "amanhã", "essa semana", "importante"  
- media: sem prazo específico ou prazo > 1 semana
- baixa: "quando puder", "sem pressa"`
        }]
      })
    });

    const data = await res.json();
    const texto = data.content?.[0]?.text || '';
    const limpo = texto.replace(/```json|```/g, '').trim();
    return JSON.parse(limpo);
  } catch (e) {
    console.error('Erro Claude API:', e.message);
    return { titulo: mensagem.substring(0, 100), prioridade: 'media', data_limite: null };
  }
}

// ==================== EVOLUTION API ====================
async function enviarMensagem(numero, texto) {
  if (!EVO_URL || !EVO_API_KEY) return;
  try {
    await fetch(`${EVO_URL}/message/sendText/${EVO_INSTANCE}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apikey': EVO_API_KEY
      },
      body: JSON.stringify({
        number: numero,
        text: texto
      })
    });
  } catch (e) {
    console.error('Erro ao enviar mensagem:', e.message);
  }
}

// ==================== WEBHOOK PRINCIPAL ====================
app.post('/webhook/whatsapp', async (req, res) => {
  res.status(200).json({ ok: true }); // responde rápido para o Evolution API

  try {
    const body = req.body;

    // Filtra apenas mensagens recebidas (não enviadas pelo bot)
    if (!body?.data?.key || body?.data?.key?.fromMe) return;
    if (body?.event !== 'messages.upsert') return;

    const numero    = body.data.key.remoteJid?.replace('@s.whatsapp.net', '');
    const mensagem  = body.data.message?.conversation ||
                      body.data.message?.extendedTextMessage?.text || '';

    if (!numero || !mensagem) return;

    console.log(`📱 Mensagem de ${numero}: ${mensagem}`);

    // 1. Busca colaborador pelo número
    const colaboradores = await supabaseQuery(
      'solicitantes', 'GET', null,
      `telefone=eq.${numero}&ativo=eq.true`
    );

    if (!colaboradores || colaboradores.length === 0) {
      await enviarMensagem(
        body.data.key.remoteJid,
        '❌ Número não cadastrado no sistema. Fale com o administrador.'
      );
      return;
    }

    const colaborador = colaboradores[0];
    console.log(`👤 Colaborador: ${colaborador.nome}`);

    // 2. Interpreta com Claude
    const tarefa = await interpretarMensagem(mensagem, colaborador.nome);
    console.log(`🤖 Tarefa interpretada:`, tarefa);

    // 3. Salva no Supabase
    const novaTarefa = {
      titulo: tarefa.titulo || mensagem.substring(0, 100),
      descricao: '',
      status: 'a_fazer',
      prioridade: tarefa.prioridade || 'media',
      responsavel_id: colaborador.id,
      responsavel_nome: colaborador.nome,
      data_limite: tarefa.data_limite || null,
      via_whatsapp: true,
      mensagem_original: mensagem,
      created_at: new Date().toISOString()
    };

    const resultado = await supabaseQuery('tarefas', 'POST', novaTarefa);
    console.log(`✅ Tarefa criada:`, resultado?.[0]?.id);

    // 4. Confirma para o colaborador
    const prioEmoji = {
      baixa: '🔵', media: '🟡', alta: '🟠', urgente: '🔴'
    };

    const confirmacao = `✅ *Tarefa registrada, ${colaborador.nome.split(' ')[0]}!*

📌 *${novaTarefa.titulo}*
${prioEmoji[novaTarefa.prioridade]} Prioridade: ${novaTarefa.prioridade.charAt(0).toUpperCase() + novaTarefa.prioridade.slice(1)}
${novaTarefa.data_limite ? `📅 Prazo: ${new Date(novaTarefa.data_limite + 'T00:00:00').toLocaleDateString('pt-BR')}` : '📅 Sem prazo definido'}
🔢 ID: #${resultado?.[0]?.id?.substring(0, 8) || '---'}`;

    await enviarMensagem(body.data.key.remoteJid, confirmacao);

  } catch (e) {
    console.error('Erro no webhook:', e);
  }
});

// ==================== HEALTH CHECK ====================
app.get('/', (req, res) => {
  res.json({
    status: 'ok',
    service: 'WhatsApp Bot — Tarefas',
    timestamp: new Date().toISOString(),
    supabase: !!SUPABASE_URL,
    claude: !!CLAUDE_API_KEY,
    evolution: !!EVO_URL
  });
});

app.get('/health', (req, res) => res.json({ ok: true }));

// ==================== START ====================
app.listen(PORT, () => {
  console.log(`🚀 Webhook server rodando na porta ${PORT}`);
  console.log(`✅ Supabase: ${SUPABASE_URL ? 'configurado' : '❌ não configurado'}`);
  console.log(`✅ Claude:   ${CLAUDE_API_KEY ? 'configurado' : '⚠️ não configurado (modo básico)'}`);
  console.log(`✅ Evolution: ${EVO_URL ? 'configurado' : '❌ não configurado'}`);
});
