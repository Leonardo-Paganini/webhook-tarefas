const express = require('express');
const app = express();
app.use(express.json({ limit: '50mb' }));

// ==================== CONFIGURAÇÕES ====================
const SUPABASE_URL     = process.env.SUPABASE_URL;
const SUPABASE_KEY     = process.env.SUPABASE_KEY;
const CLAUDE_API_KEY   = process.env.CLAUDE_API_KEY;
const EVO_URL          = process.env.EVO_URL;
const EVO_API_KEY      = process.env.EVO_API_KEY;
const EVO_INSTANCE     = process.env.EVO_INSTANCE || 'tarefas-bot';
const PORT             = process.env.PORT || 3000;

// IDs dos grupos permitidos (formato: XXXXXXXXXXX@g.us)
// Deixe vazio para aceitar mensagens diretas, adicione IDs de grupos para filtrar
// Ex: ['5514999999999-1234567890@g.us', '120363XXXXXX@g.us']
const GRUPOS_PERMITIDOS = process.env.GRUPOS_PERMITIDOS
  ? process.env.GRUPOS_PERMITIDOS.split(',').map(g => g.trim())
  : [];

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

// ==================== TRANSCREVER ÁUDIO ====================
async function transcreverAudio(base64Audio, mimetype) {
  if (!CLAUDE_API_KEY) return null;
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
        max_tokens: 500,
        messages: [{
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'Transcreva exatamente o que foi dito neste áudio. Retorne apenas a transcrição, sem comentários adicionais.'
            },
            {
              type: 'document',
              source: {
                type: 'base64',
                media_type: mimetype || 'audio/ogg',
                data: base64Audio
              }
            }
          ]
        }]
      })
    });
    const data = await res.json();
    return data.content?.[0]?.text || null;
  } catch (e) {
    console.error('Erro transcrição áudio:', e.message);
    return null;
  }
}

// ==================== CLAUDE API ====================
async function interpretarMensagem(mensagem, nomeColaborador) {
  if (!CLAUDE_API_KEY) {
    return { titulo: mensagem.substring(0, 100), prioridade: 'media', data_limite: null };
  }

  const hoje = new Date().toLocaleDateString('pt-BR');
  const hojeISO = new Date().toISOString().split('T')[0];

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
        max_tokens: 500,
        messages: [{
          role: 'user',
          content: `Você é um assistente especializado em extrair tarefas de mensagens de colaboradores de uma empresa de construção/compras.
Data de hoje: ${hoje} (${hojeISO})
Colaborador: ${nomeColaborador}
Mensagem: "${mensagem}"

Regras importantes:
- Se a pessoa disse "prazo a definir", "sem prazo", "a combinar" → data_limite deve ser null
- Se disse "hoje" → use ${hojeISO}
- Se disse "amanhã" → use o dia seguinte
- Se disse "dia 30/05" ou "30 de maio" → converta para YYYY-MM-DD
- Se disse "essa semana" → use a sexta-feira da semana atual
- Extraia o título de forma objetiva e clara (máx 80 chars)
- Se for um lembrete pessoal, mantenha o contexto (ex: "Lembrar de pagar X")
- Prioridade urgente: "urgente", "hoje", "agora", "emergência", "imediato"
- Prioridade alta: "amanhã", "essa semana", "importante", "prioritário"
- Prioridade média: prazo > 1 semana ou sem especificação
- Prioridade baixa: "quando puder", "sem pressa", "futuro"

Retorne APENAS um JSON válido sem markdown:
{
  "titulo": "título objetivo da tarefa",
  "prioridade": "baixa|media|alta|urgente",
  "data_limite": "YYYY-MM-DD ou null",
  "prazo_a_definir": true/false
}`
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

// ==================== BUSCAR ÁUDIO BASE64 ====================
async function buscarAudioBase64(messageId) {
  if (!EVO_URL || !EVO_API_KEY) return null;
  try {
    const res = await fetch(`${EVO_URL}/chat/getBase64FromMediaMessage/${EVO_INSTANCE}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': EVO_API_KEY },
      body: JSON.stringify({ message: { key: { id: messageId } }, convertToMp4: false })
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.base64 || null;
  } catch (e) {
    console.error('Erro ao buscar áudio:', e.message);
    return null;
  }
}

// ==================== EVOLUTION API ====================
async function enviarMensagem(numero, texto) {
  if (!EVO_URL || !EVO_API_KEY) return;
  try {
    await fetch(`${EVO_URL}/message/sendText/${EVO_INSTANCE}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': EVO_API_KEY },
      body: JSON.stringify({ number: numero, text: texto })
    });
  } catch (e) {
    console.error('Erro ao enviar mensagem:', e.message);
  }
}

// ==================== WEBHOOK PRINCIPAL ====================
app.post('/webhook/whatsapp', async (req, res) => {
  res.status(200).json({ ok: true });

  try {
    const body = req.body;

    // Filtra apenas mensagens recebidas
    if (!body?.data?.key || body?.data?.key?.fromMe) return;
    if (body?.event !== 'messages.upsert') return;

    const remoteJid = body.data.key.remoteJid || '';
    const isGrupo   = remoteJid.endsWith('@g.us');

    // ── FILTRO DE GRUPOS ──────────────────────────────────────
    if (GRUPOS_PERMITIDOS.length > 0) {
      // Se há grupos configurados, só aceita mensagens desses grupos
      if (!isGrupo || !GRUPOS_PERMITIDOS.includes(remoteJid)) {
        console.log(`⏭️ Ignorado (fora dos grupos permitidos): ${remoteJid}`);
        return;
      }
    } else {
      // Sem grupos configurados — aceita apenas mensagens diretas (não grupos)
      if (isGrupo) {
        console.log(`⏭️ Ignorado (grupo sem configuração): ${remoteJid}`);
        return;
      }
    }

    // Número do remetente
    const numero = isGrupo
      ? body.data.key.participant?.replace('@s.whatsapp.net', '')
      : remoteJid.replace('@s.whatsapp.net', '');

    // Detecta tipo de mensagem
    const msgData  = body.data.message;
    const isAudio  = !!(msgData?.audioMessage || msgData?.pttMessage);
    let mensagem   = msgData?.conversation || msgData?.extendedTextMessage?.text || '';

    if (!numero) return;

    // ── ÁUDIO ─────────────────────────────────────────────────
    if (isAudio && !mensagem) {
      console.log(`🎤 Áudio recebido de ${numero} — transcrevendo...`);
      const base64 = await buscarAudioBase64(body.data.key.id);
      if (base64) {
        const transcricao = await transcreverAudio(base64, 'audio/ogg');
        if (transcricao) {
          mensagem = transcricao;
          console.log(`📝 Transcrição: ${mensagem}`);
        }
      }
    }

    if (!mensagem) return;

    console.log(`📱 Mensagem de ${numero}: ${mensagem}`);

    // ── BUSCA COLABORADOR ──────────────────────────────────────
    const colaboradores = await supabaseQuery(
      'solicitantes', 'GET', null,
      `telefone=eq.${numero}&ativo=eq.true`
    );

    // Número não cadastrado — NÃO responde nada (silencioso)
    if (!colaboradores || colaboradores.length === 0) {
      console.log(`⚠️ Número não cadastrado: ${numero} — ignorando silenciosamente`);
      return;
    }

    const colaborador = colaboradores[0];
    console.log(`👤 Colaborador: ${colaborador.nome}`);

    // ── INTERPRETA COM CLAUDE ──────────────────────────────────
    const tarefa = await interpretarMensagem(mensagem, colaborador.nome);
    console.log(`🤖 Tarefa:`, tarefa);

    // ── SALVA NO SUPABASE ──────────────────────────────────────
    const novaTarefa = {
      titulo: tarefa.titulo || mensagem.substring(0, 100),
      descricao: isAudio ? `🎤 Áudio transcrito: "${mensagem}"` : '',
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
    console.log(`✅ Tarefa criada: #${resultado?.[0]?.id?.substring(0, 8)}`);

    // ── CONFIRMAÇÃO ────────────────────────────────────────────
    const prioEmoji = { baixa: '🔵', media: '🟡', alta: '🟠', urgente: '🔴' };
    const prazoTexto = tarefa.prazo_a_definir
      ? '📅 Prazo: a definir'
      : novaTarefa.data_limite
        ? `📅 Prazo: ${new Date(novaTarefa.data_limite + 'T00:00:00').toLocaleDateString('pt-BR')}`
        : '📅 Sem prazo definido';

    const confirmacao = `✅ *Tarefa registrada, ${colaborador.nome.split(' ')[0]}!*

📌 *${novaTarefa.titulo}*
${prioEmoji[novaTarefa.prioridade]} Prioridade: ${novaTarefa.prioridade.charAt(0).toUpperCase() + novaTarefa.prioridade.slice(1)}
${prazoTexto}${isAudio ? '\n🎤 Registrado via áudio' : ''}
🔢 ID: #${resultado?.[0]?.id?.substring(0, 8) || '---'}`;

    await enviarMensagem(remoteJid, confirmacao);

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
    evolution: !!EVO_URL,
    grupos_permitidos: GRUPOS_PERMITIDOS.length > 0 ? GRUPOS_PERMITIDOS : 'apenas mensagens diretas'
  });
});

app.get('/health', (req, res) => res.json({ ok: true }));

// ==================== START ====================
app.listen(PORT, () => {
  console.log(`🚀 Webhook server rodando na porta ${PORT}`);
  console.log(`✅ Supabase:  ${SUPABASE_URL ? 'configurado' : '❌ não configurado'}`);
  console.log(`✅ Claude:    ${CLAUDE_API_KEY ? 'configurado' : '⚠️ não configurado (modo básico)'}`);
  console.log(`✅ Evolution: ${EVO_URL ? 'configurado' : '❌ não configurado'}`);
  console.log(`📱 Modo: ${GRUPOS_PERMITIDOS.length > 0 ? `grupos: ${GRUPOS_PERMITIDOS.join(', ')}` : 'apenas mensagens diretas'}`);
});
