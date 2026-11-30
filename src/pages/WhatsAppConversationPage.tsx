import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeft, Check, ExternalLink, FileText, Image as ImageIcon, Link2, Loader2, MoreVertical, Mic, RefreshCw, Send, Sparkles, Unlink, UserRound, X } from 'lucide-react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { OrderLearningPanel } from '../components/whatsapp/OrderLearningPanel';
import { ClientLinkSheet } from '../components/whatsapp/ClientLinkSheet';
import { fetchClientes, linkContact, markContactSeen, setContactStatus, type ClienteLite } from '../lib/whatsappContacts';
import { refreshWhatsAppSummary } from '../hooks/useWhatsAppSummary';
import {
  audioState,
  clockTime,
  dayLabel,
  groupIntoBursts,
  isSent,
  draftState,
  readDraft,
  readFunctionError,
  relativeTime,
  replyContext,
  resolveReplyPhone,
  serviceWindowHoursLeft,
  whatsAppLink,
  writeDraft,
} from '../lib/whatsappUi';

type MapRow = {
  id: string;
  whatsapp_nome: string;
  whatsapp_perfil_nome: string | null;
  cliente_id: string | null;
  status: 'pendente' | 'vinculado' | 'ignorado';
};

type Cliente = {
  id: string;
  cliente: string;
  contato: string | null;
  cidade: string | null;
  telefone: string | number | null;
};

type Message = {
  id: string;
  mensagem: string;
  recebida_em: string;
  tipo_mensagem: string | null;
  transcricao_audio: string | null;
  audio_status: string | null;
  transcricao_erro: string | null;
  midia_legenda: string | null;
  midia_path: string | null;
  midia_nome: string | null;
  sugestao_resposta: string | null;
  sugestao_gerada_em: string | null;
  sugestao_erro: string | null;
  visualizada_em: string | null;
  direcao: string | null;
};

const MESSAGE_FIELDS =
  'id, mensagem, recebida_em, tipo_mensagem, transcricao_audio, audio_status, transcricao_erro, midia_legenda, midia_path, midia_nome, sugestao_resposta, sugestao_gerada_em, sugestao_erro, visualizada_em, direcao';
const POLL_MS = 15000;

// Signed URLs for the private photo bucket, cached for the session (they last one hour).
const imageUrlCache = new Map<string, { url: string; expires: number }>();

function useSignedUrl(path: string) {
  const [url, setUrl] = useState<string | null>(() => {
    const cached = imageUrlCache.get(path);
    return cached && cached.expires > Date.now() ? cached.url : null;
  });
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (url) return;
    let alive = true;
    supabase.storage.from('whatsapp-midia').createSignedUrl(path, 3600).then(({ data, error }) => {
      if (!alive) return;
      if (error || !data?.signedUrl) { setFailed(true); return; }
      imageUrlCache.set(path, { url: data.signedUrl, expires: Date.now() + 55 * 60 * 1000 });
      setUrl(data.signedUrl);
    });
    return () => { alive = false; };
  }, [path, url]);
  return { url, failed };
}

function MessagePdf({ path, name, sent }: { path: string; name: string | null; sent: boolean }) {
  const { url, failed } = useSignedUrl(path);
  if (failed) return null;
  return (
    <a
      href={url || undefined}
      target="_blank"
      rel="noreferrer"
      className={`mb-1 flex min-h-[44px] max-w-full items-center gap-2 rounded-2xl bg-white px-3 py-2 text-sm font-bold text-neutral-800 shadow-sm ${sent ? 'self-end' : 'self-start'}`}
    >
      <FileText size={22} className="shrink-0 text-red-600" />
      <span className="truncate">{name || 'Abrir PDF'}</span>
    </a>
  );
}

function MessageImage({ path, sent }: { path: string; sent: boolean }) {
  const { url, failed } = useSignedUrl(path);
  if (failed) return null;
  return (
    <a
      href={url || undefined}
      target="_blank"
      rel="noreferrer"
      aria-label="Abrir a foto"
      className={`mb-1 block overflow-hidden rounded-2xl bg-neutral-200 shadow-sm ${sent ? 'self-end' : 'self-start'}`}
    >
      {url ? (
        <img src={url} alt="Foto enviada pelo WhatsApp" loading="lazy" className="block max-h-64 w-auto max-w-full object-cover" />
      ) : (
        <span className="flex h-32 w-40 items-center justify-center text-neutral-400"><ImageIcon size={28} /></span>
      )}
    </a>
  );
}

export function WhatsAppConversationPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { contatoId } = useParams<{ contatoId: string }>();
  const [mapping, setMapping] = useState<MapRow | null>(null);
  const [cliente, setCliente] = useState<Cliente | null>(null);
  const [messages, setMessages] = useState<Message[]>([]); // chronological
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [manualIds, setManualIds] = useState<Set<string> | null>(null); // null = automatic (last burst)
  const [draft, setDraft] = useState('');
  // When the text in the reply box started (generated or first typed), and the AI text it came from.
  const [draftAt, setDraftAt] = useState<string | null>(null);
  const [suggestionText, setSuggestionText] = useState<string | null>(null);
  const [clearedNotice, setClearedNotice] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [sentNotice, setSentNotice] = useState<string | null>(null);
  const draftReady = useRef(false);


  const [menuOpen, setMenuOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [clientes, setClientes] = useState<ClienteLite[]>([]);
  const [clientesLoading, setClientesLoading] = useState(false);
  const [linkBusy, setLinkBusy] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const messagesRef = useRef<HTMLElement | null>(null);
  const replyRef = useRef<HTMLElement | null>(null);
  const draftBoxRef = useRef<HTMLTextAreaElement | null>(null);
  const scrolled = useRef(false);

  const loadData = useCallback(
    async (silent: boolean) => {
      if (!contatoId) return;
      if (!silent) setLoading(true);
      try {
        const { data: mapData, error: mapError } = await supabase
          .from('whatsapp_contatos_map')
          .select('id, whatsapp_nome, whatsapp_perfil_nome, cliente_id, status')
          .eq('id', contatoId)
          .maybeSingle();
        if (mapError) throw mapError;
        if (!mapData) throw new Error('Conversa não encontrada.');
        const typedMap = mapData as MapRow;
        setMapping(typedMap);

        const clientQuery = typedMap.cliente_id
          ? supabase.from('clientes').select('id, cliente, contato, cidade, telefone').eq('id', typedMap.cliente_id).maybeSingle()
          : Promise.resolve({ data: null, error: null });

        const [messageResult, clientResult] = await Promise.all([
          supabase
            .from('whatsapp_mensagens')
            .select(MESSAGE_FIELDS)
            .eq('contato_map_id', contatoId)
            .order('recebida_em', { ascending: false })
            .limit(200),
          clientQuery,
        ]);
        if (messageResult.error) throw messageResult.error;
        if (clientResult.error) throw clientResult.error;

        const chronological = ([...(messageResult.data || [])] as Message[]).reverse();
        setMessages(chronological);
        setCliente((clientResult.data || null) as Cliente | null);
        setError(null);

        if (!document.hidden && chronological.some(item => !item.visualizada_em)) {
          void markContactSeen(contatoId).then(() => refreshWhatsAppSummary());
        }
      } catch (err: any) {
        console.error('Erro ao carregar histórico do WhatsApp:', err);
        setError(err?.message || 'Não foi possível carregar a conversa.');
      } finally {
        setLoading(false);
      }
    },
    [contatoId]
  );

  useEffect(() => {
    scrolled.current = false;
    draftReady.current = false;
    setManualIds(null);
    setDraft('');
    setDraftAt(null);
    setSuggestionText(null);
    setClearedNotice(null);
    void loadData(false);
    const tick = () => {
      if (!document.hidden) void loadData(true);
    };
    const id = window.setInterval(tick, POLL_MS);
    window.addEventListener('focus', tick);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('focus', tick);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [contatoId, loadData]);

  const bursts = useMemo(() => groupIntoBursts(messages, undefined, (a, b) => isSent(a) === isSent(b)), [messages]);
  const autoContext = useMemo(() => replyContext(messages), [messages]);
  const lastBurst = autoContext.messages;
  const latest = messages.length ? messages[messages.length - 1] : null;
  // Stale/"há X" only care about what the customer wrote.
  const latestIncoming = useMemo(() => [...messages].reverse().find(item => !isSent(item)) || null, [messages]);

  const contextMessages = useMemo(() => {
    if (manualIds) return messages.filter(item => manualIds.has(item.id) && !isSent(item));
    return lastBurst;
  }, [manualIds, messages, lastBurst]);
  const target = contextMessages.length ? contextMessages[contextMessages.length - 1] : null;

  // Restore the saved draft once (or fall back to the suggestion already stored on the newest message).
  useEffect(() => {
    if (draftReady.current || loading || !contatoId) return;
    draftReady.current = true;
    const saved = readDraft(contatoId);
    if (saved) {
      setDraft(saved.text);
      const sameMessages = saved.contextIds.filter(id => messages.some(item => item.id === id));
      if (sameMessages.length > 0 && sameMessages.length === saved.contextIds.length) {
        const auto = new Set(lastBurst.map(item => item.id));
        const isAuto = sameMessages.length === auto.size && sameMessages.every(id => auto.has(id));
        if (!isAuto) setManualIds(new Set(sameMessages));
      }
      setDraftAt(new Date(saved.startedAt ?? saved.savedAt).toISOString());
      setSuggestionText(saved.suggestion ?? null);
    } else {
      const withSuggestion = [...messages].reverse().find(item => item.sugestao_resposta);
      if (withSuggestion && latestIncoming && withSuggestion.id === latestIncoming.id && !autoContext.answered) {
        setDraft(withSuggestion.sugestao_resposta || '');
        setDraftAt(withSuggestion.sugestao_gerada_em);
        setSuggestionText(withSuggestion.sugestao_resposta);
      }
    }
  }, [loading, contatoId, messages, lastBurst, latestIncoming, autoContext.answered]);

  useEffect(() => {
    if (!contatoId || !draftReady.current) return;
    writeDraft(contatoId, {
      text: draft, targetId: target?.id ?? null, contextIds: contextMessages.map(item => item.id),
      suggestion: suggestionText, startedAt: draftAt ? new Date(draftAt).getTime() : Date.now(),
    });
  }, [draft, contatoId, target, contextMessages, suggestionText, draftAt]);

  // The conversation moved on after the text in the box: clear it so the area is ready for what comes next.
  // Answered (a message went out after it) -> always cleared. Customer wrote again -> an untouched AI
  // suggestion is cleared; text the user edited stays, flagged below, with a button to clear it.
  const state = draft.trim() ? draftState(draftAt, messages) : 'current';
  useEffect(() => {
    if (!draftReady.current || state === 'current') return;
    const untouched = suggestionText !== null && draft === suggestionText;
    if (state === 'outdated' && !untouched) return;
    setDraft('');
    setDraftAt(null);
    setSuggestionText(null);
    setManualIds(null);
    setClearedNotice(state === 'answered'
      ? 'Esta conversa já foi respondida. A sugestão anterior foi removida.'
      : 'Chegou mensagem nova. A sugestão anterior foi removida; gere uma nova.');
  }, [state, draft, suggestionText]);

  const clearDraft = () => {
    setDraft('');
    setDraftAt(null);
    setSuggestionText(null);
    setManualIds(null);
  };

  useEffect(() => {
    if (loading || scrolled.current || messages.length === 0) return;
    scrolled.current = true;
    const box = messagesRef.current;
    // When the conversation has its own scroll (iPad/desktop), open it at the latest message
    // without moving the page; on phones the page itself scrolls to the end.
    if (box && box.scrollHeight > box.clientHeight + 1) box.scrollTop = box.scrollHeight;
    else bottomRef.current?.scrollIntoView({ block: 'end' });
    // Deixa a linha de botoes (WhatsApp / Enviar / Gerar) visivel ao abrir.
    replyRef.current?.scrollIntoView({ block: 'end' });
  }, [loading, messages.length]);

  // Caixa de resposta: minimo de 3 linhas, cresce com o texto ate 40% da tela.
  useLayoutEffect(() => {
    const box = draftBoxRef.current;
    if (!box) return;
    box.style.height = 'auto';
    const max = Math.round(window.innerHeight * 0.4);
    const borders = box.offsetHeight - box.clientHeight;
    box.style.height = `${Math.min(box.scrollHeight + borders, max)}px`;
    box.style.overflowY = box.scrollHeight + borders > max ? 'auto' : 'hidden';
  }, [draft, loading]);

  const stale = state === 'outdated';

  const generate = async () => {
    if (!target) return;
    setGenerating(true);
    setError(null);
    try {
      const contextIds = contextMessages.map(item => item.id);
      const { data, error: invokeError } = await supabase.functions.invoke('whatsapp-suggest', {
        body: { message_id: target.id, ...(contextIds.length > 1 ? { context_message_ids: contextIds } : {}) },
      });
      if (invokeError || data?.error) throw new Error(await readFunctionError(invokeError, data));
      const { data: fresh, error: freshError } = await supabase
        .from('whatsapp_mensagens')
        .select('sugestao_resposta, sugestao_gerada_em')
        .eq('id', target.id)
        .maybeSingle();
      if (freshError) throw freshError;
      if (!fresh?.sugestao_resposta) throw new Error('A IA não devolveu texto. Gere novamente.');
      setDraft(fresh.sugestao_resposta);
      setSuggestionText(fresh.sugestao_resposta);
      setDraftAt(fresh.sugestao_gerada_em || new Date().toISOString());
      setClearedNotice(null);
      await loadData(true);
    } catch (err: any) {
      setError(err?.message || 'Não foi possível gerar a sugestão.');
    } finally {
      setGenerating(false);
    }
  };

  const windowHours = serviceWindowHoursLeft(latestIncoming?.recebida_em);
  const canSend = Boolean(target) && Boolean(draft.trim()) && windowHours > 0 && !sending && !generating;

  const sendReply = async () => {
    if (!target || !draft.trim()) return;
    setSending(true);
    setError(null);
    try {
      const { data, error: invokeError } = await supabase.functions.invoke('whatsapp-send', {
        body: { message_id: target.id, texto: draft },
      });
      if (invokeError || data?.error) throw new Error(await readFunctionError(invokeError, data));
      setConfirmOpen(false);
      setDraft('');
      setDraftAt(null);
      setSuggestionText(null);
      setManualIds(null);
      setSentNotice(data?.warning ? 'Mensagem enviada, mas não apareceu na conversa ainda. Atualize a tela.' : 'Mensagem enviada.');
      window.setTimeout(() => setSentNotice(null), 5000);
      await loadData(true);
      void refreshWhatsAppSummary();
    } catch (err: any) {
      setConfirmOpen(false);
      setError(err?.message || 'Não foi possível enviar a mensagem.');
    } finally {
      setSending(false);
    }
  };

  // The customer file opens with a way back to this conversation.
  const openClientFile = () => {
    if (!mapping?.cliente_id) return;
    setMenuOpen(false);
    navigate(`/cliente/${mapping.cliente_id}`, { state: { backTo: location.pathname } });
  };

  const replyPhone = resolveReplyPhone(mapping?.whatsapp_nome, cliente?.telefone);
  const openWhatsApp = () => {
    if (!replyPhone.phone || !draft.trim()) return;
    window.location.href = whatsAppLink(replyPhone.phone, draft);
  };

  const toggleManual = (message: Message) => {
    setManualIds(current => {
      if (!current) return current;
      const next = new Set(current);
      if (next.has(message.id)) next.delete(message.id);
      else next.add(message.id);
      return next;
    });
  };

  const openSheet = async () => {
    setMenuOpen(false);
    setSheetOpen(true);
    if (clientes.length > 0) return;
    setClientesLoading(true);
    try {
      setClientes(await fetchClientes());
    } catch (err: any) {
      setError(err?.message || 'Não foi possível carregar os clientes do CRM.');
    } finally {
      setClientesLoading(false);
    }
  };

  const pickClient = async (clienteId: string) => {
    if (!contatoId) return;
    setLinkBusy(true);
    try {
      await linkContact(contatoId, clienteId);
      setSheetOpen(false);
      await loadData(true);
      void refreshWhatsAppSummary();
    } catch (err: any) {
      setError(err?.message || 'Não foi possível alterar o cliente.');
    } finally {
      setLinkBusy(false);
    }
  };

  const unlink = async () => {
    if (!contatoId) return;
    setMenuOpen(false);
    try {
      await setContactStatus(contatoId, 'pendente');
      void refreshWhatsAppSummary();
      navigate('/whatsapp');
    } catch (err: any) {
      setError(err?.message || 'Não foi possível desvincular o contato.');
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-64 items-center justify-center text-neutral-500">
        <Loader2 className="mr-2 animate-spin" size={20} /> Carregando conversa...
      </div>
    );
  }

  const title = mapping?.whatsapp_perfil_nome || mapping?.whatsapp_nome || 'Conversa do WhatsApp';
  const subtitle = cliente ? `${cliente.cliente}${cliente.cidade ? ` · ${cliente.cidade}` : ''}` : 'Contato não vinculado';
  const selecting = manualIds !== null;
  const contextIdSet = new Set(contextMessages.map(item => item.id));
  const now = new Date();

  return (
    <div className="mx-auto flex max-w-3xl flex-col pb-[calc(1rem+env(safe-area-inset-bottom,0px))] lg:max-w-none">
      <header className="mb-2 flex items-center gap-1">
        <button
          type="button"
          onClick={() => navigate('/whatsapp')}
          aria-label="Voltar para as conversas"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-neutral-600 hover:bg-neutral-100"
        >
          <ArrowLeft size={20} />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-base font-black text-neutral-900">{title}</h1>
          <p className="truncate text-xs font-semibold text-neutral-500">{subtitle}</p>
        </div>
        {mapping?.cliente_id && (
          <button
            type="button"
            onClick={openClientFile}
            aria-label="Abrir ficha do cliente"
            className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl px-3 text-sm font-black text-violet-700 hover:bg-violet-50"
          >
            <UserRound size={18} /> Ficha
          </button>
        )}
        <div className="relative">
          <button
            type="button"
            onClick={() => setMenuOpen(open => !open)}
            aria-label="Mais opções"
            aria-expanded={menuOpen}
            className="flex h-11 w-11 items-center justify-center rounded-xl text-neutral-600 hover:bg-neutral-100"
          >
            <MoreVertical size={20} />
          </button>
          {menuOpen && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setMenuOpen(false)} />
              <div className="absolute right-0 top-12 z-40 w-52 overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-xl">
                {mapping?.cliente_id && (
                  <button
                    type="button"
                    onClick={openClientFile}
                    className="flex min-h-[48px] w-full items-center gap-3 border-b border-neutral-100 px-4 text-left text-sm font-bold text-neutral-700 hover:bg-neutral-50"
                  >
                    <UserRound size={16} /> Ver ficha do cliente
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void openSheet()}
                  className="flex min-h-[48px] w-full items-center gap-3 px-4 text-left text-sm font-bold text-neutral-700 hover:bg-neutral-50"
                >
                  <Link2 size={16} /> Alterar cliente
                </button>
                <button
                  type="button"
                  onClick={() => void unlink()}
                  className="flex min-h-[48px] w-full items-center gap-3 border-t border-neutral-100 px-4 text-left text-sm font-bold text-red-700 hover:bg-neutral-50"
                >
                  <Unlink size={16} /> Desvincular
                </button>
              </div>
            </>
          )}
        </div>
      </header>

      {error && (
        <div className="mb-2 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Fechar aviso" className="-m-2 flex h-11 w-11 items-center justify-center">
            <X size={16} />
          </button>
        </div>
      )}

      {/* Phone: one column. iPad portrait: conversation scrolls on its own so the cards stay close.
          iPad landscape / desktop (lg): conversation on the left, reply and order cards side by side. */}
      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(360px,440px)] lg:items-start lg:gap-4">
      <section
        ref={messagesRef}
        aria-label="Mensagens"
        className="space-y-1 rounded-2xl bg-neutral-100/70 p-3 md:max-h-[55dvh] md:overflow-y-auto md:overscroll-contain lg:sticky lg:top-4 lg:max-h-[calc(100dvh-8rem)]"
      >
        {messages.length === 0 ? (
          <p className="p-8 text-center text-sm text-neutral-500">Nenhuma mensagem capturada nesta conversa.</p>
        ) : (
          bursts.map((burst, burstIndex) => {
            const first = burst[0];
            const previousBurst = bursts[burstIndex - 1];
            const showDay = !previousBurst || dayLabel(previousBurst[0].recebida_em, now) !== dayLabel(first.recebida_em, now);
            return (
              <div key={first.id} className={burstIndex > 0 ? 'pt-2' : ''}>
                {showDay && (
                  <div className="my-2 flex justify-center">
                    <span className="rounded-full bg-white px-3 py-1 text-xs font-bold text-neutral-500 shadow-sm">{dayLabel(first.recebida_em, now)}</span>
                  </div>
                )}
                {burst.map((message, index) => {
                  const state = audioState(message, now);
                  const isAudio = message.tipo_mensagem === 'audio';
                  const isPdf = message.tipo_mensagem === 'documento';
                  const isImage = message.tipo_mensagem === 'imagem' || isPdf;
                  const sent = isSent(message);
                  const inContext = !sent && contextIdSet.has(message.id);
                  const isTarget = !sent && target?.id === message.id;
                  const text = isAudio ? message.transcricao_audio : isImage ? message.midia_legenda : message.mensagem;
                  const lastInBurst = index === burst.length - 1;
                  return (
                    <div key={message.id} className={`mb-0.5 flex ${sent ? 'justify-end' : ''}`}>
                      <div className={`flex max-w-[88%] flex-col ${sent ? 'items-end' : 'items-start'}`}>
                      {isImage && message.midia_path && (isPdf
                        ? <MessagePdf path={message.midia_path} name={message.midia_nome} sent={sent} />
                        : <MessageImage path={message.midia_path} sent={sent} />)}
                      <button
                        type="button"
                        disabled={!selecting || sent}
                        onClick={() => toggleManual(message)}
                        aria-pressed={selecting ? inContext : undefined}
                        className={`max-w-full px-3 py-2 text-left shadow-sm transition ${
                          sent ? 'rounded-2xl rounded-tr-md' : 'rounded-2xl rounded-tl-md'
                        } ${selecting && !sent ? 'min-h-[44px] cursor-pointer' : 'cursor-default'} ${
                          inContext ? 'bg-violet-100 ring-2 ring-violet-400' : sent ? 'bg-green-100' : 'bg-white'
                        }`}
                      >
                        {isAudio && (
                          <span className="mb-0.5 flex items-center gap-1 text-sm font-bold text-neutral-500 md:text-xs">
                            <Mic size={13} /> {sent ? 'Seu áudio' : 'Áudio'}
                          </span>
                        )}
                        {isImage && (
                          <span className="mb-0.5 flex items-center gap-1 text-sm font-bold text-neutral-500 md:text-xs">
                            {isPdf ? <FileText size={13} /> : <ImageIcon size={13} />}{' '}
                            {isPdf ? (sent ? 'Seu PDF' : 'PDF') : sent ? 'Sua imagem' : 'Imagem'}
                          </span>
                        )}
                        {text ? (
                          <span className="block whitespace-pre-wrap break-words text-[19px] leading-snug text-neutral-900 md:text-[15px]">{text}</span>
                        ) : null}
                        {isImage && message.transcricao_audio && (
                          <span className="mt-1 block whitespace-pre-wrap break-words rounded-lg bg-neutral-100 px-2 py-1.5 text-[17px] leading-snug text-neutral-700 md:text-[13px]">
                            <span className="block text-[11px] font-black uppercase tracking-wide text-neutral-400">{isPdf ? 'O que tem no documento' : 'O que tem na imagem'}</span>
                            {message.transcricao_audio}
                          </span>
                        )}
                        {state && (
                          <span className={`mt-0.5 block text-xs font-semibold ${state.tone === 'error' ? 'text-red-700' : 'text-amber-700'}`}>{state.text}</span>
                        )}
                        {lastInBurst && (
                          <span className="mt-0.5 flex items-center justify-end gap-2 text-[13px] font-semibold text-neutral-400 md:text-[11px]">
                            {isTarget && inContext && <span className="font-black text-violet-700">A responder</span>}
                            {clockTime(message.recebida_em)}
                          </span>
                        )}
                      </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </section>

      <div className="lg:sticky lg:top-4 lg:max-h-[calc(100dvh-8rem)] lg:overflow-y-auto lg:overscroll-contain lg:pr-1">
      <section ref={replyRef} aria-label="Resposta" className="mt-3 rounded-2xl lg:mt-0 border border-violet-100 bg-violet-50/60 p-3">
        <div className="flex items-center gap-2">
          <Sparkles size={16} className="text-violet-600" />
          <h2 className="flex-1 text-sm font-black text-violet-800">Resposta</h2>
          {latestIncoming && <span className="text-xs font-semibold text-violet-500">cliente escreveu há {relativeTime(latestIncoming.recebida_em, now)}</span>}
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs font-semibold text-violet-700">
          <span>
            {contextMessages.length === 0
              ? selecting
                ? 'Toque nas mensagens do cliente que quer responder.'
                : 'Sem mensagens para responder.'
              : selecting
                ? `${contextMessages.length} ${contextMessages.length === 1 ? 'mensagem escolhida' : 'mensagens escolhidas'}. Toque nas mensagens para ajustar.`
                : autoContext.answered
                ? 'Você já respondeu. Gerar de novo usa a última sequência do cliente.'
                : `Respondendo ${contextMessages.length === 1 ? 'à última mensagem' : `às últimas ${contextMessages.length} mensagens`}.`}
          </span>
          {messages.length > 0 &&
            (selecting ? (
              <button type="button" onClick={() => setManualIds(null)} className="inline-flex min-h-[44px] items-center px-2 font-black underline">
                Voltar ao automático
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setManualIds(new Set())}
                className="inline-flex min-h-[44px] items-center px-2 font-black underline"
              >
                Escolher mensagens
              </button>
            ))}
        </div>

        <textarea
          ref={draftBoxRef}
          value={draft}
          onChange={event => {
            const value = event.target.value;
            // Typing in an empty box starts a new draft.
            if (!draft.trim() && value.trim()) {
              setDraftAt(new Date().toISOString());
              setSuggestionText(null);
            }
            setDraft(value);
            setClearedNotice(null);
          }}
          rows={3}
          placeholder="Gere uma sugestão ou escreva a resposta aqui. Nada é enviado sem você."
          className="mt-1 w-full resize-none rounded-xl border border-violet-200 bg-white p-3 text-base leading-relaxed text-neutral-900 outline-none focus:border-violet-400"
        />

        {stale && (
          <div className="mt-2 flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
            <AlertTriangle size={15} className="mt-0.5 shrink-0" />
            <span className="flex-1">Chegou mensagem nova depois deste texto. Revise ou gere de novo antes de enviar.</span>
            <button type="button" onClick={clearDraft} className="shrink-0 rounded-md border border-amber-300 bg-white px-2 py-0.5 font-black text-amber-900">
              Limpar
            </button>
          </div>
        )}

        {clearedNotice && !draft.trim() && (
          <div role="status" className="mt-2 flex items-center gap-2 rounded-lg bg-neutral-100 px-3 py-2 text-xs font-semibold text-neutral-700">
            <Check size={15} className="shrink-0" /> {clearedNotice}
          </div>
        )}

        {sentNotice && (
          <div role="status" className="mt-2 flex items-center gap-2 rounded-lg bg-green-50 px-3 py-2 text-xs font-bold text-green-800">
            <Check size={15} className="shrink-0" /> {sentNotice}
          </div>
        )}

        <div className="mt-2 flex gap-2">
          <button
            type="button"
            onClick={openWhatsApp}
            disabled={!draft.trim() || !replyPhone.phone}
            className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-green-200 bg-white px-2 text-sm font-black text-green-700 disabled:opacity-40"
          >
            <ExternalLink size={17} /> WhatsApp
          </button>
          <button
            type="button"
            onClick={() => setConfirmOpen(true)}
            disabled={!canSend}
            className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-green-600 px-2 text-sm font-black text-white disabled:opacity-40"
          >
            <Send size={17} /> Enviar
          </button>
          <button
            type="button"
            onClick={() => void generate()}
            disabled={!target || generating || !mapping?.cliente_id}
            className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-violet-200 bg-white px-2 text-sm font-black text-violet-700 disabled:opacity-40"
          >
            {generating ? <Loader2 size={17} className="animate-spin" /> : draft.trim() ? <RefreshCw size={17} /> : <Sparkles size={17} />}
            {draft.trim() ? 'Gerar de novo' : 'Gerar'}
          </button>
        </div>

        {windowHours <= 0 && latestIncoming && (
          <p className="mt-2 text-xs font-semibold text-amber-700">
            Passaram mais de 24 horas desde a última mensagem do cliente. O WhatsApp só permite enviar por aqui dentro desse prazo; use o botão "WhatsApp".
          </p>
        )}
      </section>

      {contatoId && (
        <div className="mt-3">
          <OrderLearningPanel contatoId={contatoId} />
        </div>
      )}
      </div>
      </div>

      {confirmOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label="Confirmar envio">
          <div className="w-full max-w-lg rounded-t-2xl bg-white p-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] shadow-xl sm:rounded-2xl">
            <h2 className="text-base font-black text-neutral-900">Enviar para {title}?</h2>
            <p className="mt-1 text-xs font-semibold text-neutral-500">
              Vai sair pelo WhatsApp Business agora{windowHours < 3 ? ` · restam ${Math.max(1, Math.round(windowHours * 60))} min da janela de 24 h` : ''}.
            </p>
            <div className="mt-3 max-h-[40dvh] overflow-y-auto whitespace-pre-wrap rounded-xl bg-green-50 p-3 text-base leading-relaxed text-neutral-900">
              {draft.trim()}
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                disabled={sending}
                className="min-h-[48px] rounded-xl border border-neutral-200 bg-white px-4 text-sm font-black text-neutral-700 disabled:opacity-40"
              >
                Voltar e editar
              </button>
              <button
                type="button"
                onClick={() => void sendReply()}
                disabled={sending}
                className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-green-600 px-4 text-sm font-black text-white disabled:opacity-60"
              >
                {sending ? <Loader2 size={17} className="animate-spin" /> : <Send size={17} />} {sending ? 'Enviando...' : 'Enviar agora'}
              </button>
            </div>
          </div>
        </div>
      )}

      {sheetOpen && (
        <ClientLinkSheet
          title={title}
          hintName={mapping?.whatsapp_perfil_nome || mapping?.whatsapp_nome}
          clientes={clientes}
          loading={clientesLoading}
          busy={linkBusy}
          onPick={id => void pickClient(id)}
          onClose={() => setSheetOpen(false)}
        />
      )}
    </div>
  );
}
