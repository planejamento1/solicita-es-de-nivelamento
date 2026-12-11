import { firebaseConfig } from './firebase-config.js';

const $ = id => document.getElementById(id);
const cadastro = $('cadastro');
const confirmacao = $('confirmacao');
const dialogo = $('dialogo');
const formatos = [
  ['incluir', 'Inclusão'],
  ['excluir', 'Exclusão'],
  ['renivelar', 'Renivelar']
];

let api, banco, painel, geracao, pendencia;
let registros = [];
let vista = 'ordens';
let painelOnline = false;
let listaOnline = false;
let salvando = false;
let confirmando = false;

const online = () => painelOnline && listaOnline;
const ordens = numero => api.collection(painel, 'geracoes', String(numero), 'ordens');
const mensagem = texto => { $('mensagem').textContent = texto; };

function elemento(tag, texto) {
  const node = document.createElement(tag);
  if (texto !== undefined) node.textContent = texto;
  return node;
}

function tabela(colunas, linhas, vazio) {
  const area = elemento('div');
  area.className = 'rolagem';
  const tabela = elemento('table');
  const cabecalho = tabela.createTHead().insertRow();
  for (const titulo of colunas) {
    const th = elemento('th', titulo);
    th.scope = 'col';
    cabecalho.append(th);
  }
  const corpo = tabela.createTBody();
  for (const dados of linhas) {
    const linha = corpo.insertRow();
    for (const dado of dados) {
      const celula = linha.insertCell();
      if (dado instanceof Node) celula.append(dado);
      else celula.textContent = dado ?? '';
    }
  }
  if (!linhas.length) {
    const celula = corpo.insertRow().insertCell();
    celula.colSpan = colunas.length;
    celula.textContent = vazio;
  }
  area.append(tabela);
  return area;
}

function linhaOrdem(item) {
  const referencia = api.doc(ordens(geracao), item.id);
  const marca = elemento('input');
  marca.type = 'checkbox';
  marca.checked = item.solicitado;
  marca.disabled = !online();
  marca.setAttribute('aria-label', 'Ordem ' + item.ordem + ' solicitada');
  marca.onchange = async () => {
    marca.disabled = true;
    try {
      await api.updateDoc(referencia, { solicitado: marca.checked });
    } catch (erro) {
      mensagem('Falha ao atualizar a marcação. ' + erro.message);
    } finally {
      render();
    }
  };

  const remover = elemento('button', 'Remover');
  remover.type = 'button';
  remover.className = 'perigo';
  remover.disabled = !online();
  remover.onclick = () => abrirConfirmacao('remover', item);

  const copiar = elemento('button', 'Copiar ordem');
  copiar.type = 'button';
  copiar.onclick = async () => {
    try {
      await navigator.clipboard.writeText(item.ordem);
      mensagem('Ordem ' + item.ordem + ' copiada.');
    } catch {
      mensagem('Não foi possível acessar a área de transferência. Selecione o número na tabela para copiá-lo.');
    }
  };

  return [item.chave, item.ordem, item.motivo, marca, remover, copiar];
}

function render() {
  $('conexao').textContent = online() ? 'Ao vivo' : 'Sincronizando…';
  $('adicionar').disabled = !online() || salvando;
  $('limpar').disabled = !online() || registros.length === 0;
  $('caixas').hidden = vista !== 'ordens';
  $('log').hidden = vista !== 'log';
  $('ver-ordens').setAttribute('aria-pressed', String(vista === 'ordens'));
  $('ver-log').setAttribute('aria-pressed', String(vista === 'log'));

  if (vista === 'ordens') {
    const ativas = registros.filter(item => !item.removido);
    const caixas = formatos.map(([acao, titulo]) => {
      const itens = ativas.filter(item => item.acao === acao);
      const caixa = elemento('section');
      caixa.className = 'cartao caixa';
      caixa.dataset.acao = acao;
      caixa.append(
        elemento('h2', titulo + ' (' + itens.length + ')'),
        tabela(
          ['Solicitante (chave)', 'Ordem', 'Motivo', 'Solicitado', 'Remover', 'Copiar ordem'],
          itens.map(linhaOrdem),
          'Nenhuma ordem nesta caixa.'
        )
      );
      return caixa;
    });
    $('caixas').replaceChildren(...caixas);
    return;
  }

  const eventos = registros.flatMap(item => {
    const resultado = [{
      data: item.criadoEm,
      valores: ['Cadastrou', item.chave, item.ordem, item.motivo]
    }];
    if (item.removido) {
      resultado.push({
        data: item.removidoEm,
        valores: ['Removeu', item.chaveRemocao || 'Chave não registrada', item.ordem, item.motivoRemocao]
      });
    }
    return resultado;
  });
  eventos.sort((a, b) => (b.data?.toMillis() ?? 0) - (a.data?.toMillis() ?? 0));

  $('eventos').replaceChildren(tabela(
    ['Data e hora', 'Ação', 'Chave', 'Ordem', 'Motivo'],
    eventos.map(evento => [
      evento.data?.toDate().toLocaleString('pt-BR') ?? 'Registrando…',
      ...evento.valores
    ]),
    'Nenhuma ação registrada.'
  ));
}

$('ver-ordens').onclick = () => { vista = 'ordens'; render(); };
$('ver-log').onclick = () => { vista = 'log'; render(); };

async function cadastrarOrdemUnica(item) {
  const geracaoDoCadastro = geracao;

  for (let tentativa = 0; tentativa < 5; tentativa++) {
    const estado = (await api.getDocFromServer(painel)).data();
    if (estado.geracao !== geracaoDoCadastro) {
      throw new Error('O painel foi limpo em outro acesso. Tente novamente.');
    }

    const colecao = ordens(geracaoDoCadastro);
    const consulta = api.query(colecao, api.where('ordem', '==', item.ordem));
    const resultado = await api.getDocsFromServer(consulta);
    const existente = resultado.docs.find(doc => !doc.data().removido);
    if (existente) {
      const grupo = formatos.find(([acao]) => acao === existente.data().acao);
      throw new Error('A ordem ' + item.ordem + ' já está em ' + (grupo?.[1] ?? 'uma das caixas') + '.');
    }

    const revisao = estado.revisaoCadastro ?? 0;
    const referencia = api.doc(colecao);
    const gravado = await api.runTransaction(banco, async transacao => {
      const atual = (await transacao.get(painel)).data();
      if (atual.geracao !== geracaoDoCadastro) {
        throw new Error('O painel foi limpo em outro acesso. Tente novamente.');
      }
      if ((atual.revisaoCadastro ?? 0) !== revisao) return false;

      transacao.update(painel, { revisaoCadastro: revisao + 1 });
      transacao.set(referencia, {
        ...item, solicitado: false, removido: false, criadoEm: api.serverTimestamp()
      });
      return true;
    });

    if (gravado) return;
  }

  throw new Error('Há outros cadastros em andamento. Tente novamente.');
}

cadastro.onsubmit = async evento => {
  evento.preventDefault();
  if (!online() || salvando) return;
  const item = Object.fromEntries(
    [...new FormData(cadastro)].map(([campo, valor]) => [campo, valor.trim()])
  );
  if (!item.chave || !item.ordem || !item.motivo) {
    mensagem('Preencha chave, ordem e motivo.');
    return;
  }

  salvando = true;
  render();
  try {
    await cadastrarOrdemUnica(item);
    cadastro.reset();
    cadastro.elements.chave.value = item.chave;
    cadastro.elements.acao.value = item.acao;
    cadastro.elements.ordem.focus();
    mensagem('Ordem adicionada.');
  } catch (erro) {
    mensagem('Falha ao adicionar a ordem. ' + erro.message);
  } finally {
    salvando = false;
    render();
  }
};

function abrirConfirmacao(tipo, item) {
  pendencia = { tipo, item, geracao };
  const limpar = tipo === 'limpar';
  confirmacao.reset();
  confirmacao.elements.chave.maxLength = limpar ? 80 : 4;
  confirmacao.elements.chave.inputMode = 'text';
  confirmacao.elements.chave.pattern = limpar ? '.*' : '[A-Za-z0-9]{4}';
  confirmacao.elements.chave.placeholder = limpar ? 'Sua chave' : 'Ex.: GBH3';
  confirmacao.elements.motivo.required = !limpar;
  confirmacao.elements.motivo.disabled = limpar;
  $('campo-motivo').hidden = limpar;
  $('pergunta').textContent = limpar
    ? 'Tem certeza de que deseja limpar as três caixas e o log?'
    : 'Remover a ordem ' + item.ordem + '?';
  $('confirmar').textContent = limpar ? 'Sim, limpar todos os dados' : 'Confirmar remoção';
  $('erro').textContent = '';
  dialogo.showModal();
}

$('limpar').onclick = () => abrirConfirmacao('limpar');
$('cancelar').onclick = () => dialogo.close();
dialogo.oncancel = evento => { if (confirmando) evento.preventDefault(); };

confirmacao.onsubmit = async evento => {
  evento.preventDefault();
  if (confirmando) return;
  const acao = pendencia;
  const chave = confirmacao.elements.chave.value.trim();
  const motivo = confirmacao.elements.motivo.value.trim();

  if (!online() || acao.geracao !== geracao) {
    $('erro').textContent = 'O painel mudou ou perdeu a conexão. Feche e tente novamente.';
    return;
  }
  if (!chave || (acao.tipo === 'remover' && (!/^[A-Za-z0-9]{4}$/.test(chave) || !motivo))) {
    $('erro').textContent = acao.tipo === 'remover'
      ? 'Informe uma chave com 4 letras ou números e o motivo da remoção.'
      : 'Informe sua chave para confirmar.';
    return;
  }

  confirmando = true;
  $('confirmar').disabled = true;
  $('cancelar').disabled = true;
  try {
    if (acao.tipo === 'limpar') {
      await api.runTransaction(banco, async transacao => {
        const atual = await transacao.get(painel);
        if (atual.data().geracao !== acao.geracao) {
          throw new Error('O painel já foi limpo em outro acesso.');
        }
        const anterior = String(acao.geracao);
        transacao.set(api.doc(painel, 'geracoes', anterior), {
          geracao: acao.geracao, chave, limpoEm: api.serverTimestamp()
        });
        transacao.update(painel, { geracao: acao.geracao + 1, ultimaLimpeza: anterior });
      });
      mensagem('Ordens e log limpos.');
    } else {
      await api.updateDoc(api.doc(ordens(acao.geracao), acao.item.id), {
        removido: true,
        chaveRemocao: chave,
        motivoRemocao: motivo,
        removidoEm: api.serverTimestamp()
      });
      mensagem('Ordem removida. A ação foi registrada no log.');
    }
    dialogo.close();
  } catch (erro) {
    $('erro').textContent = 'Falha ao concluir. ' + erro.message;
  } finally {
    confirmando = false;
    $('confirmar').disabled = false;
    $('cancelar').disabled = false;
  }
};

function falha(erro) {
  listaOnline = false;
  render();
  $('conexao').textContent = 'Falha de conexão';
  mensagem('Confira as regras do Firebase e recarregue a página. ' + erro.message);
}

async function iniciar() {
  if (!firebaseConfig.apiKey || !firebaseConfig.projectId) {
    $('conexao').textContent = 'Aguardando Firebase';
    mensagem('Confira o arquivo public/firebase-config.js.');
    return;
  }

  const base = 'https://www.gstatic.com/firebasejs/11.10.0/';
  const [firebase, auth, firestore] = await Promise.all([
    import(base + 'firebase-app.js'),
    import(base + 'firebase-auth.js'),
    import(base + 'firebase-firestore.js')
  ]);
  api = firestore;
  const app = firebase.initializeApp(firebaseConfig);
  await auth.signInAnonymously(auth.getAuth(app));
  banco = api.getFirestore(app);
  painel = api.doc(banco, 'paineis', 'nivelamento');

  await api.runTransaction(banco, async transacao => {
    if (!(await transacao.get(painel)).exists()) transacao.set(painel, { geracao: 0 });
  });

  let consultando = false;

  async function atualizarDados() {
    if (consultando) return;
    consultando = true;
    try {
      const estado = (await api.getDocFromServer(painel)).data();
      const resultado = await api.getDocsFromServer(ordens(estado.geracao));
      const novos = resultado.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      novos.sort((a, b) => (b.criadoEm?.toMillis() ?? 0) - (a.criadoEm?.toMillis() ?? 0));
      const mudou = geracao !== estado.geracao || !online()
        || JSON.stringify(novos)
          !== JSON.stringify(registros);

      geracao = estado.geracao;
      painelOnline = true;
      listaOnline = true;
      if (!mudou) return;

      registros = novos;
      render();
    } catch (erro) {
      // Uma limpeza simultânea pode invalidar a consulta da geração anterior.
      // A próxima atualização consulta novamente a geração atual.
      if (online() || $('conexao').textContent !== 'Falha de conexão') falha(erro);
    } finally {
      consultando = false;
    }
  }

  await atualizarDados();
  window.setInterval(atualizarDados, 2000);
}

render();
iniciar().catch(falha);
