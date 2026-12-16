import React, { Component, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  LayoutDashboard, Package, BarChart3, History, Settings, Search, Activity, Clock,
  Plus, ChevronRight, TrendingUp, Wallet,
  Layers3, CircleDollarSign, ArrowUpRight, ArrowDownRight, LogOut,
  Menu, X, Sparkles, Send, Copy, Trash2, Pencil, Check, XCircle, RefreshCw,
  Mic, Square, LoaderCircle, MessageSquare
} from 'lucide-react';
import './styles.css';

const money = value => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(value || 0));
const maxAudioBytes = Number(import.meta.env.VITE_AUDIO_MAX_BYTES) || 20 * 1024 * 1024;
const maxAudioMegabytes = Math.floor(maxAudioBytes / (1024 * 1024));
const api = async (url, options = {}) => {
  let response;
  try {
    response = await fetch(url, { ...options, headers: { 'Content-Type': 'application/json', ...options.headers } });
  } catch {
    throw new Error('Não foi possível conectar ao servidor. Verifique sua conexão e tente novamente.');
  }
  const data = await response.json().catch(() => null);
  if (response.status === 401 && typeof window !== 'undefined') window.dispatchEvent(new Event('app:unauthorized'));
  if (!response.ok) throw new Error(data?.error || 'Não foi possível concluir a ação.');
  if (data === null) throw new Error('O servidor retornou uma resposta inválida. Tente novamente.');
  return data;
};

const routes = {
  '/': 'dashboard',
  '/dashboard': 'dashboard',
  '/products': 'products',
  '/reports': 'reports',
  '/assistant': 'ai',
  '/ai': 'ai',
  '/history': 'history',
  '/settings': 'settings',
  '/ai-monitoring': 'ai-monitoring'
};
const routePaths = {
  dashboard: '/dashboard',
  products: '/products',
  reports: '/reports',
  ai: '/assistant',
  history: '/history',
  settings: '/settings',
  'ai-monitoring': '/ai-monitoring'
};
const routeFromLocation = () => {
  const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
  if (/^\/assistant\/[^/]+$/.test(pathname)) return 'ai';
  return routes[pathname] || 'not-found';
};
const conversationFromLocation = () => {
  const match = window.location.pathname.replace(/\/+$/, '').match(/^\/assistant\/([^/]+)$/);
  return match ? decodeURIComponent(match[1]) : null;
};

function PageError({ message, onRetry }) {
  return <section className="page-error" role="alert">
    <div className="page-error-icon"><XCircle size={20} /></div>
    <h2>Não foi possível carregar esta página</h2>
    <p>{message || 'Ocorreu um problema inesperado. Tente novamente.'}</p>
    <button className="secondary" onClick={onRetry}><RefreshCw size={15} />Tentar novamente</button>
  </section>;
}

class ErrorBoundary extends Component {
  state = { hasError: false, errorMessage: '' };

  static getDerivedStateFromError(error) {
    return { hasError: true, errorMessage: error?.message || 'Erro inesperado ao renderizar a página.' };
  }

  componentDidCatch(error, info) {
    console.error('Falha ao renderizar a aplicação:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return <main className="global-error" role="alert">
        <div className="page-error-icon"><XCircle size={20} /></div>
        <h1>Algo não saiu como esperado</h1>
        <p>Falha ao renderizar esta página: {this.state.errorMessage}</p>
        <button className="primary" onClick={() => window.location.reload()}>Tentar novamente</button>
      </main>;
    }
    return this.props.children;
  }
}

function Auth({ onReady }) {
  const [status, setStatus] = useState(null);
  const [statusError, setStatusError] = useState('');
  const [statusAttempt, setStatusAttempt] = useState(0);
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  useEffect(() => {
    let active = true;
    setStatusError('');
    api('/api/auth/status')
      .then(data => { if (active) { setStatus(data); setMode(data.hasUser ? 'login' : 'setup'); } })
      .catch(err => { if (active) setStatusError(err.message); });
    return () => { active = false; };
  }, [statusAttempt]);
  const submit = async event => {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      if (mode === 'setup') await api('/api/auth/setup', { method: 'POST', body: JSON.stringify(form) });
      else await api('/api/auth/login', { method: 'POST', body: JSON.stringify(form) });
      onReady();
    } catch (err) { setError(err.message); }
    finally { setSubmitting(false); }
  };
  if (statusError) return <main className="auth-page auth-error-page"><PageError message={statusError} onRetry={() => setStatusAttempt(value => value + 1)} /></main>;
  if (!status) return <div className="loading-screen"><div className="loader" /><span className="sr-only">Carregando acesso</span></div>;
  return (
    <main className="auth-page">
      <section className="auth-brand">
        <div className="brand-mark">L</div>
        <div><strong>Lucro</strong><span>Gestão inteligente</span></div>
      </section>
      <form className="auth-card" onSubmit={submit}>
        <div className="auth-heading">
          <p>{mode === 'setup' ? 'Criar conta principal' : 'Acesso ao painel'}</p>
          <h1>{mode === 'setup' ? 'Configure seu workspace' : 'Bem-vindo de volta'}</h1>
        </div>
        {mode === 'setup' && <label>Nome<input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="Seu nome" required /></label>}
        <label>E-mail<input type="email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} placeholder="voce@empresa.com" required /></label>
        <label>Senha<input type="password" value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} placeholder="Mínimo de 8 caracteres" required /></label>
        {error && <div className="form-error">{error}</div>}
        <button className="primary full" type="submit" disabled={submitting}>{submitting ? 'Aguarde…' : mode === 'setup' ? 'Criar conta' : 'Entrar'}</button>
      </form>
    </main>
  );
}

function Sidebar({ page, setPage, open, setOpen, onLogout, currentUser }) {
  const items = [
    ['dashboard', LayoutDashboard, 'Visão geral'],
    ['products', Package, 'Produtos'],
    ['reports', BarChart3, 'Relatórios'],
    ['ai', Sparkles, 'Luxus'],
    ['history', History, 'Histórico']
  ];
  if (currentUser?.is_admin) items.push(['ai-monitoring', Activity, 'Monitoramento da IA']);
  return (
    <>
      {open && <button className="mobile-overlay" onClick={() => setOpen(false)} aria-label="Fechar menu" />}
      <aside className={`sidebar ${open ? 'open' : ''}`}>
        <div className="brand"><div className="brand-mark">L</div><div><strong>Lucro</strong><span>Gestão inteligente</span></div></div>
        <nav>
          {items.map(([id, Icon, label]) => <button key={id} className={page === id ? 'active' : ''} aria-current={page === id ? 'page' : undefined} onClick={() => { setPage(id); setOpen(false); }}><Icon size={18} /><span>{label}</span>{page === id && <ChevronRight size={14} />}</button>)}
        </nav>
        <div className="sidebar-bottom">
          <button onClick={() => setPage('settings')} className={page === 'settings' ? 'active' : ''}><Settings size={18} /><span>Configurações</span></button>
          <button onClick={onLogout}><LogOut size={18} /><span>Sair</span></button>
        </div>
      </aside>
    </>
  );
}

function Metric({ label, value, icon: Icon, trend, tone }) {
  return <article className="metric-card"><div className="metric-top"><span>{label}</span><div className={`metric-icon ${tone || ''}`}><Icon size={18} /></div></div><strong>{value}</strong>{trend !== undefined && <small className={trend >= 0 ? 'positive' : 'negative'}>{trend >= 0 ? <ArrowUpRight size={13} /> : <ArrowDownRight size={13} />} {Math.abs(trend)}%</small>}</article>;
}

function Dashboard({ setPage, setProductModal }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    api('/api/dashboard')
      .then(result => { if (active) setData(result); })
      .catch(err => { if (active) setError(err.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [attempt]);
  if (loading) return <PageLoading />;
  if (error) return <PageError message={error} onRetry={() => setAttempt(value => value + 1)} />;
  if (!data) return <PageError onRetry={() => setAttempt(value => value + 1)} />;
  return (
    <div className="page">
      <header className="page-header"><div><p>Visão geral</p><h1>Bom trabalho.</h1></div><button className="primary" onClick={() => setProductModal(true)}><Plus size={17} />Novo produto</button></header>
      <section className="metrics">
        <Metric label="Produtos ativos" value={data.totalProducts} icon={Package} />
        <Metric label="Custo total" value={money(data.totalCost)} icon={Wallet} />
        <Metric label="Lucro potencial" value={money(data.potentialProfit)} icon={TrendingUp} tone="green" />
        <Metric label="Margem média" value={`${data.avgMargin}%`} icon={CircleDollarSign} tone="violet" />
      </section>
      <section className="dashboard-grid">
        <article className="panel chart-panel"><div className="panel-head"><div><p>Custo e preço</p><h3>Por unidade</h3></div><select defaultValue="all"><option value="all">Todos os produtos</option></select></div>
          {data.costPriceSeries.length ? <BarChart data={data.costPriceSeries} /> : <Empty icon={BarChart3} title="Sem dados financeiros" text="Cadastre produtos e custos para ver os indicadores." />}
        </article>
        <article className="panel"><div className="panel-head"><div><p>Lucratividade</p><h3>Produtos em destaque</h3></div></div>
          {data.mostProfitable.length ? data.mostProfitable.map(p => <button className="rank-row" key={p.id} onClick={() => setPage('products')}><span className="rank-name"><span className="rank-dot">{p.name[0]}</span><span><strong>{p.name}</strong><small>{p.category || 'Sem categoria'}</small></span></span><span className="rank-value"><strong>{money(p.totalProfit)}</strong><small>{p.realMargin}% margem</small></span></button>) : <Empty icon={TrendingUp} title="Nenhum resultado" text="Produtos lucrativos aparecerão aqui." />}
        </article>
      </section>
      <section className="dashboard-grid lower">
        <article className="panel"><div className="panel-head"><div><p>Produtos</p><h3>Adicionados recentemente</h3></div><button className="text-button" onClick={() => setPage('products')}>Ver todos</button></div>
          {data.recent.length ? data.recent.map(p => <button className="product-row" key={p.id} onClick={() => setPage('products')}><span className="product-thumb">{p.name[0]}</span><span><strong>{p.name}</strong><small>{p.category || 'Sem categoria'} · {p.quantity} {p.unit}</small></span><strong>{money(p.salePrice)}</strong></button>) : <Empty icon={Package} title="Nenhum produto" text="Comece adicionando o primeiro produto." />}
        </article>
        <article className="panel"><div className="panel-head"><div><p>Atividade</p><h3>Últimas alterações</h3></div></div>
          {data.activity.length ? data.activity.map(a => <div className="activity-row" key={a.id}><span className="activity-dot" /><div><strong>{a.operation.replaceAll('_', ' ')}</strong><small>{a.origin} · {new Date(a.created_at + ' UTC').toLocaleString('pt-BR')}</small></div></div>) : <Empty icon={History} title="Sem atividades" text="Suas alterações aparecerão aqui." />}
        </article>
      </section>
    </div>
  );
}

function BarChart({ data }) {
  const max = Math.max(...data.flatMap(d => [d.cost, d.price]), 1);
  return <div className="bars">{data.slice(0, 8).map((d, i) => <div className="bar-group" key={i}><div className="bar-track"><div className="bar cost" style={{ height: `${Math.max(4, d.cost / max * 100)}%` }} /><div className="bar price" style={{ height: `${Math.max(4, d.price / max * 100)}%` }} /></div><span title={d.name}>{d.name}</span></div>)}<div className="chart-legend"><span><i className="cost" />Custo</span><span><i className="price" />Preço</span></div></div>;
}

function Empty({ icon: Icon, title, text }) {
  return <div className="empty"><div><Icon size={20} /></div><strong>{title}</strong><p>{text}</p></div>;
}

function PageLoading() { return <div className="page-loading" role="status" aria-live="polite"><div className="loader" aria-hidden="true" /><span className="sr-only">Carregando conteúdo</span></div>; }

function ProductModal({ onClose, onSaved, product }) {
  const [categories, setCategories] = useState([]);
  const [categoryError, setCategoryError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(product ? {
    name: product.name, description: product.description || '', category: product.category || '', unit: product.unit,
    quantity: product.quantity, manual_price: product.manual_price, desired_margin: product.desired_margin,
    observations: product.observations || '', costs: product.costs || []
  } : { name: '', description: '', category: '', unit: 'un', quantity: 1, manual_price: 0, desired_margin: 30, observations: '', costs: [] });
  const [categoryAttempt, setCategoryAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    api('/api/categories')
      .then(data => { if (active) { setCategories(data); setCategoryError(''); } })
      .catch(error => { if (active) setCategoryError(error.message); });
    return () => { active = false; };
  }, [categoryAttempt]);
  const set = (key, value) => setForm(v => ({ ...v, [key]: value }));
  const addCost = () => set('costs', [...form.costs, { name: '', category: 'Ingredientes', value: '', quantity: 1, unit: 'un' }]);
  const updateCost = (index, key, value) => set('costs', form.costs.map((c, i) => i === index ? { ...c, [key]: value } : c));
  const save = async event => {
    event.preventDefault();
    setSaving(true);
    setSaveError('');
    try {
      const data = await api(product ? `/api/products/${product.id}` : '/api/products', { method: product ? 'PUT' : 'POST', body: JSON.stringify(form) });
      onSaved(data);
    } catch (error) { setSaveError(error.message); }
    finally { setSaving(false); }
  };
  const total = form.costs.reduce((sum, c) => sum + Number(c.value || 0) * Number(c.quantity || 0), 0);
  return <div className="modal-backdrop" onMouseDown={e => e.target === e.currentTarget && onClose()}><form className="modal" onSubmit={save}><header><div><p>{product ? 'Editar produto' : 'Novo produto'}</p><h2>{product ? product.name : 'Adicionar ao catálogo'}</h2></div><button type="button" className="icon-button" onClick={onClose}><X size={19} /></button></header>
    <div className="modal-content">
      <div className="form-grid"><label>Nome do produto<input value={form.name} onChange={e => set('name', e.target.value)} required /></label><label>Categoria<input list="categories" value={form.category} onChange={e => set('category', e.target.value)} placeholder="Selecione ou crie" /><datalist id="categories">{categories.map(c => <option key={c.id} value={c.name} />)}</datalist></label></div>
      <label>Margem desejada (%)<input type="number" min="0" max="99.99" step="0.01" value={form.desired_margin} onChange={e => set('desired_margin', e.target.value)} /><small>O preço sugerido é calculado automaticamente com base nos custos.</small></label>
      <details className="cost-section" open={Boolean(form.costs.length)}>
        <summary><span><strong>Custos de produção</strong><small>{form.costs.length ? `${form.costs.length} ${form.costs.length === 1 ? 'item' : 'itens'} cadastrados` : 'Opcional — adicione os ingredientes e despesas'}</small></span><strong>{money(total)}</strong></summary>
        <div className="cost-section-content">
          <div className="section-title"><div><p>Composição</p><h3>Itens e valores</h3></div><button type="button" className="secondary" onClick={addCost}><Plus size={16} />Adicionar custo</button></div>
          {categoryError && <p className="inline-error" role="status">Não foi possível carregar as categorias. <button type="button" onClick={() => setCategoryAttempt(value => value + 1)}>Tentar novamente</button></p>}
          {form.costs.map((cost, i) => <div className="cost-row" key={i}><input aria-label="Nome do custo" value={cost.name} onChange={e => updateCost(i, 'name', e.target.value)} placeholder="Ex.: farinha" /><select aria-label="Categoria do custo" value={cost.category} onChange={e => updateCost(i, 'category', e.target.value)}><option>Ingredientes</option><option>Matéria-prima</option><option>Embalagens</option><option>Energia</option><option>Gás</option><option>Mão de obra</option><option>Transporte</option><option>Outros</option></select><input aria-label="Valor unitário do custo" type="number" min="0" step="0.01" value={cost.value} onChange={e => updateCost(i, 'value', e.target.value)} placeholder="Valor" /><input aria-label="Quantidade do custo" type="number" min="0.01" step="0.01" value={cost.quantity} onChange={e => updateCost(i, 'quantity', e.target.value)} placeholder="Qtd." /><button type="button" className="icon-button" aria-label="Remover custo" onClick={() => set('costs', form.costs.filter((_, n) => n !== i))}><Trash2 size={16} /></button></div>)}
          <div className="cost-summary"><span>Custo total</span><strong>{money(total)}</strong></div>
        </div>
      </details>
      <details className="advanced-fields"><summary>Mais opções</summary><div className="advanced-fields-content">
        <label>Descrição<textarea value={form.description} onChange={e => set('description', e.target.value)} rows="2" /></label>
        <div className="form-grid three"><label>Quantidade<input type="number" min="0.01" step="0.01" value={form.quantity} onChange={e => set('quantity', e.target.value)} /></label><label>Unidade<select value={form.unit} onChange={e => set('unit', e.target.value)}><option value="un">Unidade</option><option value="kg">Quilograma</option><option value="g">Grama</option><option value="l">Litro</option><option value="cx">Caixa</option></select></label><label>Preço manual (opcional)<input type="number" min="0" step="0.01" value={form.manual_price} onChange={e => set('manual_price', e.target.value)} /></label></div>
        <label>Observações<input value={form.observations} onChange={e => set('observations', e.target.value)} /></label>
      </div></details>
      {saveError && <div className="form-error" role="alert">{saveError}</div>}
    </div>
    <footer><button type="button" className="secondary" onClick={onClose}>Cancelar</button><button className="primary" type="submit" disabled={saving}>{saving ? 'Salvando…' : product ? 'Salvar alterações' : 'Criar produto'}</button></footer>
  </form></div>;
}

function ProductDetailsModal({ product, onClose, onEdit }) {
  if (!product) return null;
  return <div className="modal-backdrop" onMouseDown={e => e.target === e.currentTarget && onClose()}><section className="modal detail-modal"><header><div><p>Detalhes do produto</p><h2>{product.name}</h2></div><button type="button" className="icon-button" onClick={onClose}><X size={19} /></button></header><div className="modal-content"><div className="detail-summary"><div><span>Custo unitário</span><strong>{money(product.unitCost)}</strong></div><div><span>Preço de venda</span><strong>{money(product.salePrice)}</strong></div><div><span>Margem real</span><strong>{product.realMargin}%</strong></div><div><span>Lucro total</span><strong>{money(product.totalProfit)}</strong></div></div><div className="detail-grid"><div><span>Categoria</span><strong>{product.category || 'Sem categoria'}</strong></div><div><span>Quantidade produzida</span><strong>{product.quantity} {product.unit}</strong></div><div><span>Margem desejada</span><strong>{product.desired_margin}%</strong></div><div><span>Markup</span><strong>{product.markup}x</strong></div></div><div className="cost-section"><div className="section-title"><div><p>Composição</p><h3>Custos cadastrados</h3></div><strong>{money(product.totalCost)}</strong></div>{product.costs?.length ? product.costs.map(cost => <div className="detail-cost" key={cost.id}><span>{cost.name}<small>{cost.category}</small></span><strong>{money(cost.subtotal)}</strong></div>) : <Empty icon={Layers3} title="Nenhum custo" text="Adicione custos para calcular a produção." />}</div></div><footer><button type="button" className="secondary" onClick={onClose}>Fechar</button><button type="button" className="primary" onClick={onEdit}><Pencil size={15} />Editar produto</button></footer></section></div>;
}

function Products({ setProductModal, setEditingProduct, setDetailProduct, refreshKey, isAdmin, onProductsChanged }) {
  const [products, setProducts] = useState([]);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [deleteAllDialog, setDeleteAllDialog] = useState(false);
  const [deleteAllCount, setDeleteAllCount] = useState(null);
  const [deleteAllConfirmationId, setDeleteAllConfirmationId] = useState(null);
  const [deleteAllLoading, setDeleteAllLoading] = useState(false);
  const [deleteAllSaving, setDeleteAllSaving] = useState(false);
  const [deleteAllError, setDeleteAllError] = useState('');
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    api(`/api/products?search=${encodeURIComponent(query)}&sort=${sort}`)
      .then(data => { if (active) setProducts(data); })
      .catch(err => { if (active) setError(err.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [query, sort, attempt, refreshKey]);
  const duplicate = async p => {
    setActionError('');
    try { await api(`/api/products/${p.id}/duplicate`, { method: 'POST' }); setAttempt(value => value + 1); }
    catch (err) { setActionError(err.message); }
  };
  const remove = async p => {
    if (!window.confirm(`Excluir o produto "${p.name}"?`)) return;
    setActionError('');
    try { await api(`/api/products/${p.id}`, { method: 'DELETE' }); setAttempt(value => value + 1); }
    catch (err) { setActionError(err.message); }
  };
  const openDeleteAllDialog = async () => {
    setDeleteAllDialog(true);
    setDeleteAllCount(null);
    setDeleteAllConfirmationId(null);
    setDeleteAllError('');
    setDeleteAllLoading(true);
    try {
      const data = await api('/api/products/bulk-delete/prepare', { method: 'POST', body: '{}' });
      setDeleteAllCount(data.count);
      setDeleteAllConfirmationId(data.confirmationId);
    } catch (err) {
      setDeleteAllError(err.message);
    } finally {
      setDeleteAllLoading(false);
    }
  };
  const cancelDeleteAll = () => {
    if (deleteAllConfirmationId) {
      api(`/api/products/bulk-delete/cancel/${deleteAllConfirmationId}`, { method: 'POST', body: '{}' })
        .catch(err => setActionError(`A prévia de exclusão não pôde ser invalidada no servidor: ${err.message}`));
    }
    setDeleteAllDialog(false);
    setDeleteAllConfirmationId(null);
  };
  const deleteAll = async () => {
    setDeleteAllSaving(true);
    setDeleteAllError('');
    try {
      await api(`/api/products/bulk-delete/confirm/${deleteAllConfirmationId}`, { method: 'POST', body: '{}' });
      setProducts([]);
      setAttempt(value => value + 1);
      onProductsChanged();
      setDeleteAllDialog(false);
      setDeleteAllConfirmationId(null);
    } catch (err) {
      setDeleteAllError(err.message);
    } finally {
      setDeleteAllSaving(false);
    }
  };
  return <div className="page"><header className="page-header"><div><p>Catálogo</p><h1>Produtos</h1></div><button className="primary" onClick={() => { setEditingProduct(null); setProductModal(true); }}><Plus size={17} />Novo produto</button></header>
    <div className="toolbar"><div className="search-box"><Search size={17} /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Buscar produtos..." aria-label="Buscar produtos" /></div><div className="toolbar-controls"><select value={sort} onChange={e => setSort(e.target.value)} aria-label="Ordenar produtos"><option value="">Ordenar</option><option value="cost">Maior custo</option><option value="price">Maior preço</option><option value="margin">Maior margem</option></select>{isAdmin && <button className="danger bulk-delete-trigger" onClick={openDeleteAllDialog}><Trash2 size={15} />Excluir todos os produtos</button>}</div></div>
    {actionError && <div className="form-error action-error" role="alert">{actionError}</div>}
    {loading ? <PageLoading /> : error ? <PageError message={error} onRetry={() => setAttempt(value => value + 1)} /> : products.length ? <div className="product-table"><div className="table-head"><span>Produto</span><span>Custo unitário</span><span>Preço de venda</span><span>Margem</span><span>Lucro total</span><span /></div>{products.map(p => <div className="table-row" key={p.id}><button className="table-product table-product-button" onClick={() => setDetailProduct(p)}><span className="product-thumb">{p.name[0]}</span><span><strong>{p.name}</strong><small>{p.category || 'Sem categoria'} · {p.quantity} {p.unit}</small></span></button><strong>{money(p.unitCost)}</strong><strong>{money(p.salePrice)}</strong><span className={`margin-pill ${p.realMargin < p.desired_margin ? 'warn' : ''}`}>{p.realMargin}%</span><strong>{money(p.totalProfit)}</strong><div className="row-actions"><button title="Editar" aria-label={`Editar ${p.name}`} onClick={() => { setEditingProduct(p); setProductModal(true); }}><Pencil size={15} /></button><button title="Duplicar" aria-label={`Duplicar ${p.name}`} onClick={() => duplicate(p)}><Copy size={15} /></button><button title="Excluir" aria-label={`Excluir ${p.name}`} onClick={() => remove(p)}><Trash2 size={15} /></button></div></div>)}</div> : <div className="panel"><Empty icon={Package} title="Nenhum produto encontrado" text="Crie seu primeiro produto para iniciar a gestão." /></div>}
    {deleteAllDialog && <div className="modal-backdrop" onMouseDown={event => event.target === event.currentTarget && !deleteAllSaving && cancelDeleteAll()}>
      <section className="modal bulk-delete-dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-all-products-title" aria-describedby="delete-all-products-description">
        <header><div><p>Ação irreversível</p><h2 id="delete-all-products-title">Excluir todos os produtos?</h2></div><button type="button" className="icon-button" aria-label="Cancelar exclusão" disabled={deleteAllSaving} onClick={cancelDeleteAll}><X size={19} /></button></header>
        <div className="modal-content" id="delete-all-products-description">
          {deleteAllLoading ? <PageLoading /> : deleteAllError ? <div className="form-error" role="alert">{deleteAllError}<button type="button" className="text-button" onClick={openDeleteAllDialog}>Tentar novamente</button></div> : <div className="bulk-delete-summary">
            {deleteAllCount === 0 ? <p><strong>Não há produtos cadastrados para excluir.</strong></p> : <>
              <div className="bulk-delete-count">{deleteAllCount}</div>
              <p><strong>{deleteAllCount === 1 ? '1 produto será excluído permanentemente.' : `${deleteAllCount} produtos serão excluídos permanentemente.`}</strong></p>
              <p>Os custos relacionados também serão removidos. Esta ação não pode ser desfeita.</p>
            </>}
          </div>}
        </div>
        <footer><button type="button" className="secondary" disabled={deleteAllSaving} onClick={cancelDeleteAll}>Cancelar</button><button type="button" className="danger" disabled={deleteAllLoading || deleteAllSaving || deleteAllConfirmationId === null || deleteAllCount === null || deleteAllCount === 0 || Boolean(deleteAllError)} onClick={deleteAll}>{deleteAllSaving ? 'Excluindo…' : 'Confirmar exclusão'}</button></footer>
      </section>
    </div>}
  </div>;
}

function MarkdownMessage({ content }) {
  return <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
    table: ({ node, ...props }) => <div className="table-wrap"><table {...props} /></div>
  }}>{content}</ReactMarkdown>;
}

function AudioTranscript({ row }) {
  const original = row.original_transcript || row.content;
  return <details className="audio-transcript">
    <summary><Mic size={14} /><span>Transcrição do áudio</span><ChevronRight size={14} /></summary>
    <div className="audio-transcript-content">
      <section><strong>Transcrição original</strong><p>{original}</p></section>
      {row.translation && <section><strong>Tradução · Português (Brasil)</strong><p>{row.translation}</p></section>}
    </div>
  </details>;
}

function DeleteConversationDialog({ conversation, onCancel, onConfirm, loading, error }) {
  if (!conversation) return null;
  return <div className="modal-backdrop conversation-delete-backdrop">
    <section className="conversation-delete-dialog" role="dialog" aria-modal="true" aria-labelledby="delete-conversation-title">
      <h2 id="delete-conversation-title">Excluir conversa?</h2>
      <p>Esta conversa e todas as mensagens relacionadas serão excluídas permanentemente.</p>
      {error && <div className="form-error" role="alert">{error}</div>}
      <footer>
        <button type="button" className="secondary" onClick={onCancel} disabled={loading}>Cancelar</button>
        <button type="button" className="danger" onClick={onConfirm} disabled={loading}>{loading ? 'Excluindo…' : 'Confirmar exclusão'}</button>
      </footer>
    </section>
  </div>;
}

function AIChat({ conversationId, onConversationCreated, onConversationDeleted, onProductsChanged, initialNotice, onNoticeDisplayed }) {
  const [history, setHistory] = useState([]);
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const [recording, setRecording] = useState(false);
  const [microphoneRequesting, setMicrophoneRequesting] = useState(false);
  const [recordingElapsed, setRecordingElapsed] = useState(0);
  const [recordedAudio, setRecordedAudio] = useState(null);
  const [audioDuration, setAudioDuration] = useState(0);
  const [audioTranscribing, setAudioTranscribing] = useState(false);
  const [audioError, setAudioError] = useState('');
  const [confirmations, setConfirmations] = useState([]);
  const [processingConfirmationId, setProcessingConfirmationId] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState('');
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [deleteDialog, setDeleteDialog] = useState(false);
  const [deletingConversation, setDeletingConversation] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const previousConversationId = useRef(conversationId || '');
  const messagesContainer = useRef(null);
  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const recordingStartedAt = useRef(0);
  const recordingTimer = useRef(null);
  const recordingChunks = useRef([]);
  const discardRecording = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    let active = true;
    setHistoryLoading(true);
    setHistoryError('');
    if (previousConversationId.current && previousConversationId.current !== (conversationId || '')) setConfirmations([]);
    previousConversationId.current = conversationId || '';
    api(`/api/ai/history?conversationId=${encodeURIComponent(conversationId || '')}`)
      .then(data => {
        if (!active) return;
        setHistory(data.length || !initialNotice ? data : [{ role: 'assistant', content: initialNotice }]);
        if (initialNotice) onNoticeDisplayed();
      })
      .catch(error => { if (active) setHistoryError(error.message); })
      .finally(() => { if (active) setHistoryLoading(false); });
    return () => { active = false; };
  }, [historyAttempt, conversationId]);
  useEffect(() => {
    const container = messagesContainer.current;
    if (container) container.scrollTop = container.scrollHeight;
  }, [history, historyLoading, loading, audioTranscribing, confirmations]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearInterval(recordingTimer.current);
      if (recorderRef.current?.state === 'recording') {
        discardRecording.current = true;
        recorderRef.current.stop();
      }
      streamRef.current?.getTracks().forEach(track => track.stop());
    };
  }, []);
  const submitMessage = async (text, audioTranscript = null) => {
    if (!text || loading || audioTranscribing || microphoneRequesting || confirmations.length) return;
    setMessage('');
    setLoading(true);
    const userMessage = audioTranscript
      ? { role: 'user', content: text, input_type: 'audio', original_transcript: audioTranscript.original, translation: audioTranscript.translation }
      : { role: 'user', content: text };
    setHistory(h => [...h, userMessage]);
    try {
      const data = await api('/api/ai/chat', {
        method: 'POST',
        body: JSON.stringify({
          message: text,
          conversationId,
          ...(audioTranscript ? {
            inputType: 'audio',
            originalTranscript: audioTranscript.original,
            translation: audioTranscript.translation
          } : {})
        })
      });
      setHistory(h => [...h, { role: 'assistant', content: data.reply }]);
      setConfirmations(data.confirmations || []);
      if (!conversationId && data.conversationId) onConversationCreated(data.conversationId);
    } catch (error) {
      const friendly = /groq|integração|api.?key/i.test(error.message)
        ? 'O Luxus está temporariamente indisponível. Tente novamente em alguns instantes.'
        : error.message;
      setHistory(h => [...h, { role: 'assistant', content: friendly }]);
    } finally { setLoading(false); }
  };
  const send = async event => {
    event?.preventDefault();
    await submitMessage(message.trim());
  };
  const startRecording = async () => {
    setAudioError('');
    setRecordedAudio(null);
    setAudioDuration(0);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setAudioError('Este navegador não permite gravar áudio. Atualize-o ou digite sua mensagem.');
      return;
    }
    setMicrophoneRequesting(true);
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted.current) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      streamRef.current = stream;
      const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']
        .find(type => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      recorderRef.current = recorder;
      recordingChunks.current = [];
      discardRecording.current = false;
      recordingStartedAt.current = Date.now();
      recorder.addEventListener('dataavailable', event => {
        if (!event.data.size) return;
        recordingChunks.current.push(event.data);
        const totalBytes = recordingChunks.current.reduce((total, chunk) => total + chunk.size, 0);
        if (totalBytes > maxAudioBytes) {
          discardRecording.current = true;
          setAudioError(`A gravação ultrapassou o limite de ${maxAudioMegabytes} MB e foi descartada.`);
          if (recorder.state === 'recording') recorder.stop();
          stream.getTracks().forEach(track => track.stop());
          setRecording(false);
        }
      });
      recorder.addEventListener('stop', () => {
        clearInterval(recordingTimer.current);
        stream.getTracks().forEach(track => track.stop());
        streamRef.current = null;
        recorderRef.current = null;
        if (discardRecording.current) {
          discardRecording.current = false;
          return;
        }
        const blob = new Blob(recordingChunks.current, { type: recorder.mimeType || 'audio/webm' });
        if (!blob.size) {
          setAudioError('A gravação ficou vazia. Verifique o microfone e tente novamente.');
          return;
        }
        setRecordedAudio(blob);
        setAudioDuration(Math.max(1, Math.round((Date.now() - recordingStartedAt.current) / 1000)));
      });
      recorder.start();
      setRecordingElapsed(0);
      setRecording(true);
      recordingTimer.current = setInterval(() => {
        setRecordingElapsed(Math.floor((Date.now() - recordingStartedAt.current) / 1000));
      }, 250);
    } catch (error) {
      stream?.getTracks().forEach(track => track.stop());
      streamRef.current = null;
      if (!mounted.current) return;
      const permissionDenied = error.name === 'NotAllowedError' || error.name === 'SecurityError';
      setAudioError(permissionDenied
        ? 'Permita o acesso ao microfone nas configurações do navegador e tente novamente.'
        : 'Não foi possível iniciar o microfone. Verifique se ele está conectado e tente novamente.');
    } finally { if (mounted.current) setMicrophoneRequesting(false); }
  };
  const stopRecording = () => {
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
    setRecording(false);
    clearInterval(recordingTimer.current);
    streamRef.current?.getTracks().forEach(track => track.stop());
  };
  const cancelAudio = () => {
    if (recorderRef.current?.state === 'recording') {
      discardRecording.current = true;
      recorderRef.current.stop();
      streamRef.current?.getTracks().forEach(track => track.stop());
    }
    clearInterval(recordingTimer.current);
    setRecording(false);
    setRecordedAudio(null);
    setRecordingElapsed(0);
    setAudioDuration(0);
    setAudioError('');
  };
  const sendAudio = async () => {
    if (!recordedAudio || audioTranscribing || loading || confirmations.length) return;
    setAudioError('');
    setAudioTranscribing(true);
    try {
      const data = await api('/api/ai/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': recordedAudio.type || 'audio/webm' },
        body: recordedAudio
      });
      const originalTranscript = data.transcript?.trim();
      const translation = data.translation?.trim() || '';
      const messageForLuxus = translation || originalTranscript;
      if (!originalTranscript || !messageForLuxus) throw new Error('Não foi possível identificar uma fala nesse áudio. Tente gravar novamente.');
      setRecordedAudio(null);
      setAudioDuration(0);
      setAudioTranscribing(false);
      await submitMessage(messageForLuxus, { original: originalTranscript, translation });
    } catch (error) {
      setAudioError(error.message);
    } finally { setAudioTranscribing(false); }
  };
  const formatDuration = seconds => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  const confirm = async item => {
    if (processingConfirmationId) return;
    setProcessingConfirmationId(item.id);
    try {
      const result = await api(`/api/ai/confirm/${item.id}`, { method: 'POST', body: JSON.stringify({ conversationId: item.conversationId || conversationId }) });
      setConfirmations(c => c.filter(x => x.id !== item.id));
      setHistory(h => [...h, { role: 'assistant', content: result.message }]);
      if (['create_product', 'update_product', 'delete_product', 'duplicate_product'].includes(item.operation)) onProductsChanged();
      if (result.deletedConversation) onConversationDeleted(result.message);
    } catch (error) { setHistory(h => [...h, { role: 'assistant', content: `Não foi possível concluir a operação: ${error.message}` }]); }
    finally { setProcessingConfirmationId(null); }
  };
  const cancel = async item => {
    if (processingConfirmationId) return;
    setProcessingConfirmationId(item.id);
    try {
      const result = await api(`/api/ai/cancel/${item.id}`, { method: 'POST', body: JSON.stringify({ conversationId: item.conversationId || conversationId }) });
      setConfirmations(c => c.filter(x => x.id !== item.id));
      setHistory(h => [...h, { role: 'assistant', content: result.message }]);
    } catch (error) { setHistory(h => [...h, { role: 'assistant', content: `Não foi possível cancelar a operação: ${error.message}` }]); }
    finally { setProcessingConfirmationId(null); }
  };
  const previewChanges = item => {
    if (['delete_product', 'delete_conversation', 'clear_conversation_history'].includes(item.operation)) {
      return <div className="change-preview"><div><span>{item.operation === 'delete_product' ? 'Produto' : 'Histórico'}</span><small>Esta ação exige confirmação</small><strong>{item.target.name} será excluído</strong></div></div>;
    }
    if (item.operation === 'duplicate_product') {
      return <div className="change-preview"><div><span>Produto original</span><small>Custos e ingredientes serão copiados</small><strong>{item.target.name}</strong></div></div>;
    }
    const changes = item.changes || {};
    const current = item.target || {};
    const rows = [];
    if (item.operation === 'create_product') rows.push(['Produto', 'Novo produto', changes.name || current.name || 'A criar']);
    if (changes.name && item.operation === 'update_product') rows.push(['Nome', current.name || '—', changes.name]);
    if (changes.quantity !== undefined) rows.push(['Quantidade', item.operation === 'create_product' ? '—' : current.quantity ?? '—', changes.quantity]);
    if (changes.desired_margin !== undefined) rows.push(['Margem', item.operation === 'create_product' ? '—' : `${current.desired_margin ?? '—'}%`, `${changes.desired_margin}%`]);
    if (changes.manual_price !== undefined) rows.push(['Preço de venda', item.operation === 'create_product' ? 'Calculado automaticamente' : money(current.salePrice ?? current.manual_price), Number(changes.manual_price) ? money(changes.manual_price) : 'Calculado automaticamente']);
    if (changes.category !== undefined) rows.push(['Categoria', current.category || 'Sem categoria', changes.category || 'Sem categoria']);
    if (changes.description !== undefined) rows.push(['Descrição', current.description || 'Sem descrição', changes.description || 'Removida']);
    if (changes.costs !== undefined) {
      const costsTotal = changes.costs.reduce((sum, cost) => sum + Number(cost.value || 0) * Number(cost.quantity || 1), 0);
      rows.push(['Custos', 'Composição atual', changes.costs.length
        ? `${changes.costs.length} ${changes.costs.length === 1 ? 'item' : 'itens'} · ${money(costsTotal)}`
        : 'Todos os custos serão removidos']);
    }
    return rows.length
      ? <div className="change-preview">{rows.map(([label, before, after]) => <div key={label}><span>{label}</span><small>{before}</small><strong>{after}</strong></div>)}</div>
      : <p className="confirmation-preview">Nenhum valor específico foi alterado.</p>;
  };
  const deleteCurrentConversation = async () => {
    if (!conversationId || deletingConversation) return;
    setDeletingConversation(true);
    setDeleteError('');
    try {
      await api(`/api/ai/conversations/${encodeURIComponent(conversationId)}`, { method: 'DELETE' });
      setHistory([]);
      setConfirmations([]);
      setDeleteDialog(false);
      onConversationDeleted();
    } catch (error) { setDeleteError(error.message); }
    finally { setDeletingConversation(false); }
  };
  return <div className="chat-layout"><header className="chat-header"><div className="ai-avatar"><Sparkles size={18} /></div><div><p>Seu assistente pessoal de gestão</p><h1>Luxus</h1></div><span className="status-pill"><i />Pronto para ajudar</span>{conversationId && <button className="icon-button delete-conversation-button" aria-label="Excluir conversa" title="Excluir conversa" onClick={() => { setDeleteError(''); setDeleteDialog(true); }}><Trash2 size={17} /></button>}</header>
    <div className="chat-messages" ref={messagesContainer}>
      {historyLoading && <PageLoading />}
      {historyError && <PageError message={historyError} onRetry={() => setHistoryAttempt(value => value + 1)} />}
      {!historyLoading && !historyError && !history.length && <div className="chat-welcome"><div className="ai-avatar large"><Sparkles size={24} /></div><p className="luxus-eyebrow">LUXUS · GESTÃO PESSOAL</p><h2>Vamos cuidar do seu negócio.</h2><p>Converse normalmente. Posso analisar custos, comparar produtos e ajudar a decidir os próximos passos.</p><div className="suggestions">{['Quanto custa produzir meu produto mais lucrativo?', 'Quais produtos precisam de reajuste?', 'Compare meus produtos'].map(text => <button key={text} onClick={() => setMessage(text)}><Sparkles size={14} />{text}</button>)}</div></div>}
      {history.map((row, i) => <div key={row.id || i} className={`message ${row.role}`}><div className="message-avatar" aria-label={row.role === 'assistant' ? 'Luxus' : 'Você'} title={row.role === 'assistant' ? 'Luxus' : 'Você'}>{row.role === 'assistant' ? <Sparkles size={15} /> : 'V'}</div><div className="message-content"><span className="message-author">{row.role === 'assistant' ? 'Luxus' : 'Você'}</span><div className="message-bubble">{row.role === 'assistant' ? <MarkdownMessage content={row.content} /> : row.input_type === 'audio' ? <AudioTranscript row={row} /> : row.content}</div></div></div>)}
      {audioTranscribing && <div className="audio-processing" role="status"><LoaderCircle size={16} className="audio-spinner" />Luxus está transcrevendo seu áudio…</div>}
      {loading && <div className="message assistant" aria-live="polite"><div className="message-avatar" aria-label="Luxus"><Sparkles size={15} /></div><div className="message-content"><span className="message-author">Luxus está analisando</span><div className="message-bubble typing"><i /><i /><i /></div></div></div>}
      {confirmations.map(item => {
        const destructive = ['delete_product', 'delete_conversation', 'clear_conversation_history'].includes(item.operation);
        const processing = processingConfirmationId === item.id;
        return <div className="confirmation-card" key={item.id}><div className="confirmation-icon">{destructive ? <Trash2 size={18} /> : item.operation === 'create_product' ? <Package size={18} /> : <Pencil size={18} />}</div><div className="confirmation-info"><small>{item.title}</small><strong>{item.target.name}</strong><div className="confirmation-preview">{previewChanges(item)}</div></div><div className="confirmation-actions"><button className="danger" disabled={Boolean(processingConfirmationId)} onClick={() => cancel(item)}><XCircle size={16} />Cancelar</button><button className="primary" disabled={Boolean(processingConfirmationId)} onClick={() => confirm(item)}>{processing ? <LoaderCircle size={16} className="audio-spinner" /> : <Check size={16} />}{processing ? 'Executando…' : 'Confirmar'}</button></div></div>;
      })}
    </div>
    <form className={`chat-input ${recording || recordedAudio ? 'audio-mode' : ''}`} onSubmit={send}>
      {audioError && <p className="audio-error" role="alert">{audioError}</p>}
      {recording
        ? <div className="audio-capture-status" role="status"><span className="recording-dot" />Gravando áudio · {formatDuration(recordingElapsed)}</div>
        : recordedAudio
          ? <div className="audio-capture-status"><Mic size={17} />Áudio pronto · {formatDuration(audioDuration)}</div>
          : <input aria-label="Mensagem para Luxus" value={message} onChange={e => setMessage(e.target.value)} placeholder="Converse com Luxus sobre seu negócio…" disabled={historyLoading || Boolean(historyError) || loading || audioTranscribing || Boolean(confirmations.length)} />}
      {recording
        ? <><button type="button" className="recording-stop" aria-label="Finalizar gravação" onClick={stopRecording}><Square size={16} /></button><button type="button" className="audio-cancel" aria-label="Cancelar gravação" onClick={cancelAudio}><X size={18} /></button></>
        : recordedAudio
          ? <><button type="button" className="audio-cancel" aria-label="Cancelar áudio" onClick={cancelAudio}><X size={18} /></button><button type="button" aria-label="Enviar áudio" disabled={audioTranscribing || loading || historyLoading || Boolean(historyError) || Boolean(confirmations.length)} onClick={sendAudio}>{audioTranscribing ? <LoaderCircle size={18} className="audio-spinner" /> : <Send size={18} />}</button></>
          : <><button type="button" className="microphone-button" aria-label={microphoneRequesting ? 'Aguardando acesso ao microfone' : 'Gravar áudio'} disabled={microphoneRequesting || loading || audioTranscribing || historyLoading || Boolean(historyError) || Boolean(confirmations.length)} onClick={startRecording}>{microphoneRequesting ? <LoaderCircle size={18} className="audio-spinner" /> : <Mic size={18} />}</button><button type="submit" aria-label="Enviar mensagem" disabled={!message.trim() || microphoneRequesting || loading || audioTranscribing || historyLoading || Boolean(historyError) || Boolean(confirmations.length)}><Send size={18} /></button></>}
    </form>
    <DeleteConversationDialog conversation={deleteDialog ? { id: conversationId } : null} onCancel={() => setDeleteDialog(false)} onConfirm={deleteCurrentConversation} loading={deletingConversation} error={deleteError} />
  </div>;
}

function ReportTable({ rows, columns }) {
  if (!rows?.length) return <Empty icon={BarChart3} title="Sem dados" text="Não há registros para os filtros selecionados." />;
  const format = (key, value) => {
    if (['salePrice','unitCost','totalCost','unitProfit','totalProfit','cost','price','profit'].includes(key)) return money(value);
    if (['realMargin','desiredMargin','margin'].includes(key)) return `${value}%`;
    return value ?? '—';
  };
  return <div className="report-table"><div className="report-table-head">{columns.map(([key, label]) => <span key={key}>{label}</span>)}</div>{rows.map((row, index) => <div className="report-table-row" key={row.id || index}>{columns.map(([key]) => <strong key={key}>{format(key, row[key])}</strong>)}</div>)}</div>;
}

function ReportBars({ rows, valueKey, labelKey, suffix = '' }) {
  if (!rows?.length) return <Empty icon={BarChart3} title="Sem dados" text="Não há registros para este indicador." />;
  const values = rows.map(row => Number(row[valueKey]) || 0);
  const max = Math.max(...values.map(value => Math.abs(value)), 1);
  return <div className="report-bars">{rows.map((row, index) => {
    const value = Number(row[valueKey]) || 0;
    return <div className="report-row" key={index}><span title={row[labelKey]}>{row[labelKey]}</span><div><i className={value < 0 ? 'negative' : ''} style={{ width: `${Math.max(2, Math.min(100, Math.abs(value) / max * 100))}%` }} /></div><strong>{suffix ? `${value}${suffix}` : money(value)}</strong></div>;
  })}</div>;
}

function Reports() {
  const [report, setReport] = useState(null);
  const [categories, setCategories] = useState([]);
  const [categoriesError, setCategoriesError] = useState('');
  const [categoriesAttempt, setCategoriesAttempt] = useState(0);
  const [tab, setTab] = useState('overview');
  const [filters, setFilters] = useState({ product: '', category: '', from: '', to: '', minMargin: '', maxMargin: '', minCost: '', profitability: '' });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const buildQuery = () => {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([key, value]) => { if (value !== '') params.set(key, value); });
    return params.toString();
  };
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const query = buildQuery();
      setReport(await api(`/api/reports${query ? `?${query}` : ''}`));
    } catch (err) {
      setError(err.message);
    } finally { setLoading(false); }
  };
  useEffect(() => {
    let active = true;
    api('/api/categories').then(data => { if (active) { setCategories(data); setCategoriesError(''); } })
      .catch(error => { if (active) setCategoriesError(error.message); });
    return () => { active = false; };
  }, [categoriesAttempt]);
  useEffect(() => { load(); }, [attempt]);
  const updateFilter = (key, value) => setFilters(current => ({ ...current, [key]: value }));
  const download = async (format) => {
    try {
      const query = buildQuery();
      const response = await fetch(`/api/reports/export.${format}${query ? `?${query}` : ''}`);
      if (!response.ok) throw new Error('Não foi possível exportar o relatório.');
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `relatorio-lucro.${format}`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof TypeError ? 'Não foi possível conectar ao servidor para exportar o relatório. Tente novamente.' : err.message);
    }
  };
  const reset = () => setFilters({ product: '', category: '', from: '', to: '', minMargin: '', maxMargin: '', minCost: '', profitability: '' });
  if (!report && loading) return <PageLoading />;
  if (!report && error) return <div className="page"><header className="page-header"><div><p>Análises</p><h1>Relatórios</h1></div></header><PageError message={error} onRetry={() => setAttempt(value => value + 1)} /></div>;
  const summary = report?.summary || { productCount: 0, categoryCount: 0, totalCost: 0, totalProfit: 0, avgMargin: 0 };
  return <div className="page reports-page">
    <header className="page-header">
      <div><p>Análises</p><h1>Relatórios</h1></div>
      <div className="header-actions"><button className="secondary" onClick={() => download('csv')}><ArrowDownRight size={15} />CSV</button><button className="secondary" onClick={() => download('pdf')}><ArrowDownRight size={15} />PDF</button></div>
    </header>
    <section className="report-toolbar">
      <div className="filter-grid">
        <label>Produto<input value={filters.product} onChange={e => updateFilter('product', e.target.value)} placeholder="Nome ou ID" /></label>
        <label>Categoria<select value={filters.category} onChange={e => updateFilter('category', e.target.value)}><option value="">Todas</option>{categories.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}</select></label>
        <details className="filter-advanced"><summary>Filtros avançados</summary><div className="filter-grid">
          <label>De<input type="date" value={filters.from} onChange={e => updateFilter('from', e.target.value)} /></label>
          <label>Até<input type="date" value={filters.to} onChange={e => updateFilter('to', e.target.value)} /></label>
          <label>Margem mínima<input type="number" value={filters.minMargin} onChange={e => updateFilter('minMargin', e.target.value)} placeholder="0%" /></label>
          <label>Margem máxima<input type="number" value={filters.maxMargin} onChange={e => updateFilter('maxMargin', e.target.value)} placeholder="100%" /></label>
          <label>Custo mínimo<input type="number" step="0.01" value={filters.minCost} onChange={e => updateFilter('minCost', e.target.value)} placeholder="R$" /></label>
          <label>Lucratividade<select value={filters.profitability} onChange={e => updateFilter('profitability', e.target.value)}><option value="">Todas</option><option value="positive">Positiva</option><option value="negative">Negativa</option></select></label>
        </div></details>
      </div>
      {categoriesError && <p className="inline-error" role="status">Não foi possível carregar as categorias. <button type="button" onClick={() => setCategoriesAttempt(value => value + 1)}>Tentar novamente</button></p>}
      <div className="filter-actions"><button className="secondary" onClick={reset}>Limpar</button><button className="primary" onClick={load} disabled={loading}>{loading ? 'Atualizando…' : 'Aplicar filtros'}</button></div>
    </section>
    {error && <div className="form-error action-error" role="alert">{error}</div>}
    <section className="metrics">
      <Metric label="Produtos" value={summary.productCount} icon={Package} />
      <Metric label="Custo consolidado" value={money(summary.totalCost)} icon={Wallet} />
      <Metric label="Lucro potencial" value={money(summary.totalProfit)} icon={TrendingUp} tone="green" />
      <Metric label="Margem média" value={`${summary.avgMargin}%`} icon={CircleDollarSign} tone="violet" />
    </section>
    <nav className="report-tabs" aria-label="Tipos de relatório">
      {[['overview','Visão geral'],['cost','Custos'],['margin','Margens'],['profit','Lucratividade'],['evolution','Evolução'],['history','Histórico']].map(([id,label]) => <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>{label}</button>)}
    </nav>
    {report && summary.productCount === 0 ? <article className="panel"><Empty icon={BarChart3} title="Nenhum dado encontrado" text="Aplique filtros diferentes ou cadastre produtos para gerar este relatório." /></article> : report && <>
      {tab === 'overview' && <section className="dashboard-grid reports-grid"><article className="panel"><div className="panel-head"><div><p>Resumo</p><h3>Produtos analisados</h3></div></div><ReportTable rows={report.products} columns={[['name','Produto'],['category','Categoria'],['salePrice','Preço'],['realMargin','Margem']]} /></article><article className="panel"><div className="panel-head"><div><p>Comparação</p><h3>Lucratividade</h3></div></div><ReportBars rows={report.profitabilityReport} valueKey="totalProfit" labelKey="name" /></article></section>}
      {tab === 'cost' && <article className="panel"><div className="panel-head"><div><p>Análise</p><h3>Custos por produto</h3></div></div><ReportTable rows={report.costReport} columns={[['name','Produto'],['totalCost','Custo total'],['unitCost','Custo unitário']]} /></article>}
      {tab === 'margin' && <article className="panel"><div className="panel-head"><div><p>Análise</p><h3>Margens desejadas e reais</h3></div></div><ReportBars rows={report.marginReport} valueKey="realMargin" labelKey="name" suffix="%" /></article>}
      {tab === 'profit' && <article className="panel"><div className="panel-head"><div><p>Análise</p><h3>Lucratividade por produto</h3></div></div><ReportTable rows={report.products} columns={[['name','Produto'],['unitProfit','Lucro por unidade'],['totalProfit','Lucro total'],['realMargin','Margem']]} /></article>}
      {tab === 'evolution' && <section className="dashboard-grid reports-grid"><article className="panel"><div className="panel-head"><div><p>Histórico</p><h3>Evolução dos custos</h3></div></div>{report.costEvolution.length ? <ReportBars rows={report.costEvolution} valueKey="value" labelKey="name" /> : <Empty icon={BarChart3} title="Sem histórico de custos" text="Os próximos registros de alteração terão pontos de evolução." />}</article><article className="panel"><div className="panel-head"><div><p>Histórico</p><h3>Evolução dos preços</h3></div></div>{report.priceEvolution.length ? <ReportBars rows={report.priceEvolution} valueKey="value" labelKey="name" /> : <Empty icon={BarChart3} title="Sem histórico de preços" text="As próximas alterações de preço gerarão pontos reais." />}</article></section>}
      {tab === 'history' && <article className="panel"><div className="panel-head"><div><p>Auditoria</p><h3>Histórico de alterações</h3></div></div>{report.activity.length ? <div className="report-history">{report.activity.map((item, index) => <div key={index}><strong>{item.operation.replaceAll('_',' ')}</strong><span>{item.origin}</span><time>{new Date(item.createdAt + ' UTC').toLocaleString('pt-BR')}</time></div>)}</div> : <Empty icon={History} title="Sem alterações" text="Não há histórico no período selecionado." />}</article>}
    </>}
  </div>;
}

function HistoryPage({ onOpenConversation, onNewConversation }) {
  const [items, setItems] = useState([]);
  const [conversations, setConversations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [conversationsLoading, setConversationsLoading] = useState(true);
  const [error, setError] = useState('');
  const [conversationsError, setConversationsError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    api('/api/activity')
      .then(data => { if (active) setItems(data); })
      .catch(err => { if (active) setError(err.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [attempt]);
  useEffect(() => {
    let active = true;
    setConversationsLoading(true);
    setConversationsError('');
    api('/api/ai/conversations')
      .then(data => { if (active) setConversations(data); })
      .catch(err => { if (active) setConversationsError(err.message); })
      .finally(() => { if (active) setConversationsLoading(false); });
    return () => { active = false; };
  }, [attempt]);
  const deleteConversation = async () => {
    if (!deleteTarget || deleteLoading) return;
    setDeleteLoading(true);
    setDeleteError('');
    try {
      await api(`/api/ai/conversations/${encodeURIComponent(deleteTarget.id)}`, { method: 'DELETE' });
      setConversations(current => current.filter(item => item.id !== deleteTarget.id));
      setDeleteTarget(null);
    } catch (err) { setDeleteError(err.message); }
    finally { setDeleteLoading(false); }
  };
  return <div className="page"><header className="page-header"><div><p>Atividade</p><h1>Histórico</h1></div></header>
    <section className="conversation-history-section">
      <header className="history-section-header"><div><p>Luxus</p><h2>Conversas</h2></div><button className="primary" onClick={onNewConversation}><Plus size={16} />Nova conversa</button></header>
      {conversationsLoading ? <PageLoading /> : conversationsError ? <PageError message={conversationsError} onRetry={() => setAttempt(value => value + 1)} /> : <article className="panel conversation-list">
        {conversations.length ? conversations.map(item => <div className="conversation-row" key={item.id}>
          <button className="conversation-open" onClick={() => onOpenConversation(item.id)}>
            <span className="conversation-icon"><MessageSquare size={17} /></span>
            <span className="conversation-summary"><strong>{item.title}</strong><small>{item.last_message || 'Conversa com Luxus'}</small><time>{new Date(item.updated_at + ' UTC').toLocaleString('pt-BR')}</time></span>
            <ChevronRight size={17} />
          </button>
          <button className="conversation-delete" aria-label={`Excluir conversa: ${item.title}`} title="Excluir conversa" onClick={() => { setDeleteError(''); setDeleteTarget(item); }}><Trash2 size={16} /></button>
        </div>) : <Empty icon={MessageSquare} title="Nenhuma conversa salva" text="Suas conversas com Luxus aparecerão aqui." />}
      </article>}
    </section>
    <section className="activity-history-section">
      <header className="history-section-header"><div><p>Registro</p><h2>Atividade recente</h2></div></header>
      {loading ? <PageLoading /> : error ? <PageError message={error} onRetry={() => setAttempt(value => value + 1)} /> : <article className="panel history-panel">{items.length ? items.map(item => <div className="history-row" key={item.id}><div className="history-icon"><History size={16} /></div><div><strong>{item.operation.replaceAll('_', ' ')}</strong><small>{item.origin} · {new Date(item.created_at + ' UTC').toLocaleString('pt-BR')}</small></div><span className="status-pill small">{item.result}</span></div>) : <Empty icon={History} title="Nenhum registro" text="As alterações realizadas no sistema serão registradas aqui." />}</article>}
    </section>
    <DeleteConversationDialog conversation={deleteTarget} onCancel={() => setDeleteTarget(null)} onConfirm={deleteConversation} loading={deleteLoading} error={deleteError} />
  </div>;
}

function formatMonitorDate(value) {
  if (!value) return '—';
  const date = new Date(`${String(value).replace(' ', 'T')}Z`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('pt-BR');
}

function AIMonitoringPage() {
  const [summary, setSummary] = useState(null);
  const [dailyUsage, setDailyUsage] = useState([]);
  const [errorBreakdown, setErrorBreakdown] = useState([]);
  const [logs, setLogs] = useState([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [filters, setFilters] = useState({ model: '', status: '', errorType: '', provider: '', feature: '', from: '', to: '' });
  const [modelDraft, setModelDraft] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const pageSize = 50;

  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ limit: String(pageSize), offset: String(offset) });
    Object.entries(filters).forEach(([key, value]) => { if (value) query.set(key, value); });
    setLoading(true);
    setError('');
    Promise.all([
      api('/api/admin/ai/monitoring'),
      api(`/api/admin/ai/logs?${query}`)
    ]).then(([monitoring, result]) => {
      if (!active) return;
      if (!monitoring || !monitoring.summary || typeof monitoring.summary !== 'object' || !Array.isArray(monitoring.models)) {
        throw new Error('A API de monitoramento retornou um formato inválido para o resumo ou a lista de modelos.');
      }
      const metricFields = [
        'totalCalls', 'successfulCalls', 'failedCalls', 'undeliveredResponses', 'successRate', 'inputTokens',
        'outputTokens', 'totalTokens', 'averageDurationMs', 'fallbackCount', 'transcriptionCount',
        'transcriptionErrors', 'transcriptionAverageDurationMs', 'translationErrors', 'internalErrors'
      ];
      if (metricFields.some(field => !Number.isFinite(Number(monitoring.summary[field])))
        || monitoring.models.some(model => !model || typeof model.model !== 'string' || typeof model.status !== 'string')) {
        throw new Error('O resumo da API contém métricas ausentes ou inválidas.');
      }
      if (!result || !Array.isArray(result.logs) || !Number.isFinite(Number(result.total))) {
        throw new Error('A API de logs retornou um formato inválido para o histórico de requisições.');
      }
      if (!Array.isArray(monitoring.dailyUsage) || !Array.isArray(monitoring.errorBreakdown)) {
        throw new Error('A API de monitoramento retornou um formato inválido para os gráficos de consumo ou erros.');
      }
      if (monitoring.dailyUsage.some(day => !day || !/^\d{4}-\d{2}-\d{2}$/.test(day.date)
        || !Number.isFinite(Number(day.input_tokens)) || !Number.isFinite(Number(day.output_tokens)))
        || monitoring.errorBreakdown.some(item => !item || typeof item.error_type !== 'string' || !Number.isFinite(Number(item.count)))
        || result.logs.some(log => !log || typeof log.id !== 'string' || typeof log.model !== 'string'
          || typeof log.provider !== 'string' || typeof log.status !== 'string' || !Number.isFinite(Number(log.duration_ms)))) {
        throw new Error('A API retornou registros ou indicadores malformados; nenhum conteúdo foi renderizado como se fosse válido.');
      }
      const normalizedSummary = { ...monitoring.summary, models: monitoring.models };
      metricFields.forEach(field => { normalizedSummary[field] = Number(normalizedSummary[field]); });
      setSummary(normalizedSummary);
      setDailyUsage(monitoring.dailyUsage);
      setErrorBreakdown(monitoring.errorBreakdown);
      setLogs(result.logs);
      setTotal(Number(result.total));
      setSelectedId(current => result.logs.some(log => log.id === current) ? current : null);
    }).catch(err => {
      if (active) setError(err.message);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [filters, offset, refreshKey]);

  useEffect(() => {
    const timer = setInterval(() => setRefreshKey(value => value + 1), 30000);
    return () => clearInterval(timer);
  }, []);

  const updateFilter = (key, value) => {
    setOffset(0);
    setFilters(current => ({ ...current, [key]: value }));
    if (key === 'model') setModelDraft(value);
  };
  const selectedLog = logs.find(log => log.id === selectedId);
  const statusLabels = {
    healthy: 'IA funcionando',
    degraded: 'IA funcionando com falhas ou fallback',
    unavailable: 'IA indisponível',
    unknown: 'Aguardando chamadas reais'
  };
  const modelOptions = [...new Set([...(summary?.models || []).map(model => model.model), ...logs.map(log => log.model), filters.model].filter(Boolean))];
  const errorTypes = [
    'invalid_request', 'model_incompatible', 'invalid_api_key', 'access_denied', 'model_not_found',
    'timeout', 'rate_limit', 'provider_error', 'provider_unavailable', 'empty_response', 'invalid_response',
    'connection_error', 'missing_api_key', 'tool_interpretation', 'tool_execution', 'd1_unavailable', 'internal_error'
  ];
  const maxDailyTokens = Math.max(1, ...dailyUsage.map(day => Number(day.input_tokens || 0) + Number(day.output_tokens || 0)));
  const maxErrorCount = Math.max(1, ...errorBreakdown.map(item => Number(item.count || 0)));

  return <div className="page ai-monitoring-page">
    <header className="page-header"><div><p>Operação e diagnóstico</p><h1>Monitoramento da IA</h1></div><button className="secondary" onClick={() => setRefreshKey(value => value + 1)}><RefreshCw size={15} />Atualizar</button></header>
    {loading && !summary && <PageLoading />}
    {error && <div className="ai-monitor-error" role="alert">
      <div><strong>{summary ? 'A atualização do monitoramento falhou' : 'Não foi possível carregar o monitoramento'}</strong><p>{error}</p>
        {summary && <small>Os dados exibidos podem estar desatualizados.</small>}</div>
      <button className="secondary" onClick={() => setRefreshKey(value => value + 1)} disabled={loading}><RefreshCw size={15} />Tentar novamente</button>
    </div>}
    {!loading && !summary && !error && <div className="ai-monitor-empty-state"><Activity size={20} /><strong>O serviço não retornou dados de monitoramento.</strong><p>Confira a conexão e tente atualizar. Nenhuma operação de IA foi executada por esta tela.</p></div>}
    {summary && <section className={`ai-monitor-status ${summary.status}`} role="status">
      <div><strong>{statusLabels[summary.status] || statusLabels.unknown}</strong><p>{summary.alert?.message || 'Estado calculado a partir das chamadas reais; nenhuma chamada de teste é executada.'}</p>
        <small>Provedor: {summary.provider || '—'} · Modelo principal: {summary.primaryModel || '—'}</small></div>
      <div className="ai-monitor-last-events">
        <small>{summary.lastSuccessfulCall ? `Último sucesso: ${formatMonitorDate(summary.lastSuccessfulCall)}` : 'Ainda não há sucesso registrado'}</small>
        <small>{summary.lastFailure ? `Última falha: ${formatMonitorDate(summary.lastFailure)}` : 'Ainda não há falhas registradas'}</small>
      </div>
    </section>}
    {summary && <section className="metrics ai-monitor-metrics">
      <Metric label="Chamadas ao provedor" value={summary.totalCalls.toLocaleString('pt-BR')} icon={Activity} />
      <Metric label="Chamadas bem-sucedidas" value={summary.successfulCalls.toLocaleString('pt-BR')} icon={Check} tone="green" />
      <Metric label="Chamadas com erro" value={summary.failedCalls.toLocaleString('pt-BR')} icon={XCircle} />
      <Metric label="Taxa de sucesso" value={`${summary.successRate}%`} icon={Activity} />
      <Metric label="Tokens de entrada" value={summary.inputTokens.toLocaleString('pt-BR')} icon={ArrowDownRight} />
      <Metric label="Tokens de saída" value={summary.outputTokens.toLocaleString('pt-BR')} icon={ArrowUpRight} />
      <Metric label="Consumo total" value={summary.totalTokens.toLocaleString('pt-BR')} icon={Wallet} />
      <Metric label="Tempo médio" value={`${summary.averageDurationMs.toLocaleString('pt-BR')} ms`} icon={Clock} />
      <Metric label="Fallbacks acionados" value={summary.fallbackCount.toLocaleString('pt-BR')} icon={RefreshCw} />
      <Metric label="Transcrições Whisper" value={`${summary.transcriptionCount.toLocaleString('pt-BR')} · ${summary.transcriptionErrors} falhas`} icon={Mic} />
      <Metric label="Tempo médio de transcrição" value={`${summary.transcriptionAverageDurationMs.toLocaleString('pt-BR')} ms`} icon={Clock} />
      <Metric label="Falhas de tradução de áudio" value={summary.translationErrors.toLocaleString('pt-BR')} icon={XCircle} />
      <Metric label="Erros internos do backend" value={summary.internalErrors.toLocaleString('pt-BR')} icon={XCircle} />
      <Metric label="Respostas finais não entregues" value={summary.undeliveredResponses.toLocaleString('pt-BR')} icon={XCircle} />
    </section>}
    {summary && <p className="ai-monitor-note">Tokens somam somente valores retornados pela Groq; chamadas sem métricas de uso aparecem como “—” no detalhe.</p>}
    {summary && <section className="ai-monitor-visuals">
      <article className="panel ai-monitor-chart">
        <div className="panel-head"><div><p>Consumo</p><h3>Tokens por dia · últimos 14 dias</h3></div><small>Entrada e saída</small></div>
        <div className="ai-monitor-chart-legend"><span><i className="input" />Entrada</span><span><i className="output" />Saída</span></div>
        {dailyUsage.length ? <div className="ai-monitor-daily-chart">{dailyUsage.map(day => {
          const input = Number(day.input_tokens || 0);
          const output = Number(day.output_tokens || 0);
          return <div className="ai-monitor-daily-row" key={day.date}>
            <time>{new Date(`${day.date}T00:00:00`).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}</time>
            <div className="ai-monitor-stacked-bar" title={`${input.toLocaleString('pt-BR')} entrada · ${output.toLocaleString('pt-BR')} saída`}>
              <i className="input" style={{ width: `${input / maxDailyTokens * 100}%` }} />
              <i className="output" style={{ width: `${output / maxDailyTokens * 100}%` }} />
            </div>
            <strong>{(input + output).toLocaleString('pt-BR')}</strong>
          </div>;
        })}</div> : <p className="ai-monitor-empty">Sem consumo registrado neste período.</p>}
      </article>
      <article className="panel ai-monitor-chart">
        <div className="panel-head"><div><p>Falhas</p><h3>Erros mais frequentes</h3></div><small>Últimos 90 dias</small></div>
        {errorBreakdown.length ? <div className="ai-monitor-error-chart">{errorBreakdown.map(item => <div className="ai-monitor-error-row" key={item.error_type}>
          <span>{String(item.error_type).replaceAll('_', ' ')}</span><div><i style={{ width: `${Number(item.count || 0) / maxErrorCount * 100}%` }} /></div><strong>{Number(item.count || 0).toLocaleString('pt-BR')}</strong>
        </div>)}</div> : <p className="ai-monitor-empty">Nenhum erro registrado no período.</p>}
      </article>
    </section>}
    {summary && <section className="panel ai-monitor-models">
      <div className="panel-head"><div><p>Disponibilidade observada</p><h3>Modelos configurados</h3></div><small>Atualizado por chamadas reais, sem sondagem</small></div>
      <div className="ai-monitor-model-grid">{summary.models.map(model => <article key={model.model}>
        <strong>{model.model}</strong><span>{model.role === 'principal' ? 'Principal' : model.role === 'transcription' ? 'Transcrição (Whisper)' : 'Fallback'}</span>
        <small>{model.status === 'success' ? 'Última chamada bem-sucedida' : model.status === 'error' ? `Última chamada falhou${model.lastErrorType ? `: ${model.lastErrorType}` : ''}` : 'Nenhuma chamada registrada'}</small>
        <time>{formatMonitorDate(model.lastCallAt)}</time>
      </article>)}</div>
    </section>}
    <section className="panel ai-monitor-log-panel">
      <div className="panel-head"><div><p>Chamadas reais · retenção de 90 dias</p><h3>Histórico de logs</h3></div><small>{total.toLocaleString('pt-BR')} registros</small></div>
      <div className="ai-monitor-filters">
        <label>Modelo<input list="ai-monitor-model-options" value={modelDraft} placeholder="Todos os modelos" onChange={event => setModelDraft(event.target.value)} onBlur={() => updateFilter('model', modelDraft.trim())} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); updateFilter('model', modelDraft.trim()); } }} /><datalist id="ai-monitor-model-options">{modelOptions.map(model => <option key={model} value={model} />)}</datalist></label>
        <label>Provedor<select value={filters.provider} onChange={event => updateFilter('provider', event.target.value)}><option value="">Todos</option><option value="groq">Groq</option><option value="luxus-backend">Backend Luxus</option></select></label>
        <label>Status<select value={filters.status} onChange={event => updateFilter('status', event.target.value)}><option value="">Todos</option><option value="success">Sucesso</option><option value="error">Erro</option></select></label>
        <label>Tipo de erro<select value={filters.errorType} onChange={event => updateFilter('errorType', event.target.value)}><option value="">Todos</option>{errorTypes.map(type => <option key={type} value={type}>{type.replaceAll('_', ' ')}</option>)}</select></label>
        <label>Funcionalidade<select value={filters.feature} onChange={event => updateFilter('feature', event.target.value)}><option value="">Todas</option><option value="chat">Conversa</option><option value="audio_transcription">Transcrição Whisper</option><option value="audio_translation">Tradução de áudio</option><option value="tool_interpretation">Interpretação de ferramenta</option><option value="tool_execution">Execução de ferramenta</option><option value="monitoring">Monitoramento</option></select></label>
        <label>De<input type="date" value={filters.from} onChange={event => updateFilter('from', event.target.value)} /></label>
        <label>Até<input type="date" value={filters.to} onChange={event => updateFilter('to', event.target.value)} /></label>
        <button className="text-button ai-monitor-clear" onClick={() => { setOffset(0); setModelDraft(''); setFilters({ model: '', status: '', errorType: '', provider: '', feature: '', from: '', to: '' }); }}>Limpar filtros</button>
      </div>
      {loading && !logs.length ? <PageLoading /> : <div className="ai-monitor-table-wrap">
        <table className="ai-monitor-table">
          <thead><tr><th>Horário</th><th>Modelo</th><th>Provedor</th><th>Status</th><th>Tokens</th><th>Duração</th><th>Funcionalidade</th></tr></thead>
          <tbody>{logs.map(log => <tr key={log.id} className={selectedId === log.id ? 'selected' : ''} onClick={() => setSelectedId(current => current === log.id ? null : log.id)} tabIndex={0} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') setSelectedId(current => current === log.id ? null : log.id); }}>
            <td>{formatMonitorDate(log.created_at)}</td><td>{log.response_model || log.model}</td><td>{log.provider}</td><td><span className={`ai-monitor-badge ${log.status}`}>{log.status === 'success' ? 'Sucesso' : 'Erro'}</span></td><td>{log.total_tokens ?? '—'}</td><td>{log.duration_ms} ms</td><td>{log.feature}</td>
          </tr>)}</tbody>
        </table>
        {!logs.length && <p className="ai-monitor-empty">{loading ? 'Carregando logs…' : 'Nenhum registro corresponde aos filtros.'}</p>}
      </div>}
      <div className="ai-monitor-pagination"><button className="secondary" disabled={offset === 0 || loading} onClick={() => setOffset(value => Math.max(0, value - pageSize))}>Anteriores</button><span>{total ? `${offset + 1}–${Math.min(offset + pageSize, total)} de ${total}` : '0 registros'}</span><button className="secondary" disabled={offset + pageSize >= total || loading} onClick={() => setOffset(value => value + pageSize)}>Próximos</button></div>
    </section>
    {selectedLog && <section className="panel ai-monitor-details">
      <div className="panel-head"><div><p>Detalhes técnicos</p><h3>{selectedLog.response_model || selectedLog.model} · {selectedLog.status === 'success' ? 'Sucesso' : selectedLog.error_type || 'Erro'}</h3></div><button className="text-button" onClick={() => setSelectedId(null)}>Fechar</button></div>
      <dl>
        <div><dt>Requisição</dt><dd>{selectedLog.request_id}</dd></div><div><dt>ID do provedor</dt><dd>{selectedLog.provider_request_id || 'Não fornecido'}</dd></div>
        <div><dt>Correlação / operação</dt><dd>{selectedLog.correlation_id || selectedLog.operation_id}</dd></div><div><dt>Provedor / funcionalidade</dt><dd>{selectedLog.provider} · {selectedLog.feature}</dd></div>
        <div><dt>HTTP / duração</dt><dd>{selectedLog.http_status ?? '—'} · {selectedLog.duration_ms} ms</dd></div>
        <div><dt>Resposta final entregue</dt><dd>{selectedLog.final_response_delivered === 1 ? 'Sim' : selectedLog.final_response_delivered === 0 ? 'Não' : 'Pendente ou não aplicável'}</dd></div>
        <div><dt>Tokens entrada / saída / total</dt><dd>{selectedLog.input_tokens ?? '—'} / {selectedLog.output_tokens ?? '—'} / {selectedLog.total_tokens ?? '—'}</dd></div>
        <div><dt>Fallback</dt><dd>{selectedLog.fallback_triggered ? `Acionou → ${selectedLog.fallback_model || 'modelo seguinte'}` : selectedLog.fallback_used ? `Modelo alternativo usado: ${selectedLog.fallback_model || selectedLog.model}` : 'Não acionado'}</dd></div>
        <div><dt>Conversa / tentativa</dt><dd>{selectedLog.conversation_id || '—'} · {selectedLog.attempt}</dd></div>
        {selectedLog.error_message && <div className="ai-monitor-error-detail"><dt>Mensagem técnica sanitizada</dt><dd>{selectedLog.error_message}</dd></div>}
      </dl>
    </section>}
  </div>;
}

function SettingsPage() {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    api('/api/ai/status')
      .then(data => { if (active) setStatus(data); })
      .catch(err => { if (active) setError(err.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [attempt]);
  const assistantConfigured = Boolean(status?.configured);
  return <div className="page"><header className="page-header"><div><p>Preferências</p><h1>Configurações</h1></div></header>
    <section className="settings-group"><div><p>Assistente pessoal</p><h2>Luxus</h2><span>Ajuda com seus produtos, custos e decisões do negócio.</span></div>
      {loading ? <PageLoading /> : error ? <PageError message={error} onRetry={() => setAttempt(value => value + 1)} /> : <article className="panel integration"><div className="integration-head"><div className="integration-logo"><Sparkles size={18} /></div><span className={`status-pill ${assistantConfigured ? '' : 'warning'}`}><i />{assistantConfigured ? 'Configurado' : 'Indisponível'}</span></div><h3>Assistente Luxus</h3><p>{assistantConfigured ? 'Você pode conversar com Luxus pelo menu principal.' : 'Luxus não está configurado no momento. As demais funções da plataforma continuam funcionando.'}</p></article>}
    </section>
  </div>;
}

function NotFound({ onHome }) {
  return <div className="page"><PageError message="Este endereço não corresponde a uma página da plataforma." onRetry={onHome} /></div>;
}

function App() {
  const [ready, setReady] = useState(null);
  const [currentUser, setCurrentUser] = useState(null);
  const [page, setPage] = useState(routeFromLocation);
  const [chatConversationId, setChatConversationId] = useState(conversationFromLocation);
  const [aiNotice, setAiNotice] = useState('');
  const clearAiNotice = useCallback(() => setAiNotice(''), []);
  const [authAttempt, setAuthAttempt] = useState(0);
  const [authError, setAuthError] = useState('');
  const [logoutError, setLogoutError] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [productModal, setProductModal] = useState(false);
  const [productsVersion, setProductsVersion] = useState(0);
  const [editingProduct, setEditingProduct] = useState(null);
  const [detailProduct, setDetailProduct] = useState(null);
  useEffect(() => {
    const handlePopState = () => {
      setPage(routeFromLocation());
      setChatConversationId(conversationFromLocation());
    };
    const handleUnauthorized = () => {
      setReady(false);
      setAuthError('');
      setProductModal(false);
      setDetailProduct(null);
    };
    window.addEventListener('popstate', handlePopState);
    window.addEventListener('app:unauthorized', handleUnauthorized);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('app:unauthorized', handleUnauthorized);
    };
  }, []);
  const navigate = (target, conversationId = null) => {
    const path = target === 'ai' && conversationId
      ? `${routePaths.ai}/${encodeURIComponent(conversationId)}`
      : routePaths[target];
    if (!path) return;
    if (window.location.pathname !== path) window.history.pushState({}, '', path);
    setPage(target);
    setChatConversationId(target === 'ai' ? conversationId : null);
    setSidebarOpen(false);
  };
  useEffect(() => {
    let active = true;
    setAuthError('');
    api('/api/auth/status')
      .then(data => { if (active) setReady(data.hasUser ? 'checking' : 'login'); })
      .catch(error => { if (active) { setAuthError(error.message); setReady('connection-error'); } });
    return () => { active = false; };
  }, [authAttempt]);
  useEffect(() => {
    if (ready !== 'checking') return undefined;
    let active = true;
    api('/api/dashboard')
      .then(() => { if (active) setReady(true); })
      .catch(error => {
        if (!active) return;
        if (/não autenticado|sessão inválida|sessão expirada|usuário não encontrado/i.test(error.message)) setReady(false);
        else { setAuthError(error.message); setReady('connection-error'); }
      });
    return () => { active = false; };
  }, [ready]);
  useEffect(() => {
    if (ready !== true) {
      setCurrentUser(null);
      return undefined;
    }
    let active = true;
    api('/api/auth/me')
      .then(user => { if (active) setCurrentUser(user); })
      .catch(() => { if (active) setCurrentUser(null); });
    return () => { active = false; };
  }, [ready]);
  const retryAuth = () => { setReady(null); setAuthError(''); setAuthAttempt(value => value + 1); };
  const logout = async () => {
    setLogoutError('');
    try { await api('/api/auth/logout', { method: 'POST', body: '{}' }); setReady(false); }
    catch (error) { setLogoutError(error.message); }
  };
  if (ready === 'connection-error') return <main className="auth-page auth-error-page"><PageError message={authError} onRetry={retryAuth} /></main>;
  if (ready === null || ready === 'checking') return <div className="loading-screen"><div className="loader" /><span className="sr-only">Verificando acesso</span></div>;
  if (ready === 'login' || ready === false) return <Auth onReady={() => setReady(true)} />;
  return <div className="app-shell"><Sidebar page={page} setPage={navigate} open={sidebarOpen} setOpen={setSidebarOpen} onLogout={logout} currentUser={currentUser} /><main className="main"><div className="mobile-header"><button className="icon-button" onClick={() => setSidebarOpen(true)} aria-label="Abrir menu"><Menu size={20} /></button><div className="brand-inline"><div className="brand-mark">L</div><strong>Lucro</strong></div><span className="mobile-header-spacer" aria-hidden="true" /></div>
    {logoutError && <div className="form-error action-error" role="alert">{logoutError}</div>}
    {page === 'dashboard' && <Dashboard setPage={navigate} setProductModal={v => { setEditingProduct(null); setProductModal(v); }} />}
    {page === 'products' && <Products refreshKey={productsVersion} isAdmin={Boolean(currentUser?.is_admin)} onProductsChanged={() => setProductsVersion(value => value + 1)} setProductModal={setProductModal} setEditingProduct={setEditingProduct} setDetailProduct={setDetailProduct} />}
    {page === 'reports' && <Reports />}
    {page === 'ai' && <AIChat conversationId={chatConversationId} onConversationCreated={id => navigate('ai', id)} onConversationDeleted={message => { if (message) setAiNotice(message); navigate('ai'); }} onProductsChanged={() => setProductsVersion(value => value + 1)} initialNotice={aiNotice} onNoticeDisplayed={clearAiNotice} />}
    {page === 'history' && <HistoryPage onOpenConversation={id => navigate('ai', id)} onNewConversation={() => navigate('ai')} />}
    {page === 'ai-monitoring' && (currentUser?.is_admin ? <AIMonitoringPage /> : <NotFound onHome={() => navigate('dashboard')} />)}
    {page === 'settings' && <SettingsPage />}
    {page === 'not-found' && <NotFound onHome={() => navigate('dashboard')} />}
  </main>{productModal && <ProductModal product={editingProduct} onClose={() => setProductModal(false)} onSaved={() => { setProductModal(false); setProductsVersion(value => value + 1); }} />}{detailProduct && <ProductDetailsModal product={detailProduct} onClose={() => setDetailProduct(null)} onEdit={() => { setEditingProduct(detailProduct); setDetailProduct(null); setProductModal(true); }} />}</div>;
}

createRoot(document.getElementById('root')).render(<ErrorBoundary><App /></ErrorBoundary>);
