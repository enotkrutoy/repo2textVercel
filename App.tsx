
import React, { useState, useCallback, useEffect, useRef } from 'react';
import { 
  Search, 
  Github, 
  Info, 
  Copy, 
  Download, 
  AlertCircle,
  Loader2,
  ChevronRight,
  FileCode,
  Type,
  Image as ImageIcon,
  Key,
  Globe,
  ExternalLink,
  ShieldCheck
} from 'lucide-react';
import { 
  parseSourceUrl, 
  fetchTree, 
  fetchFiles, 
  sortTreeItems,
  fetchRepoInfo
} from './services/sourceService';
import { GitHubItem, RepoDetails, TreeNode, SelectionState, FileContent } from './types';
import FileTree from './components/FileTree';
// @ts-ignore
import { jsPDF } from 'jspdf';

const COMMON_EXTENSIONS = new Set(['js', 'ts', 'jsx', 'tsx', 'py', 'java', 'cpp', 'h', 'html', 'css', 'md', 'json', 'txt', 'go', 'rs', 'php', 'rb', 'sql', 'yaml', 'yml', 'toml', 'sh', 'Dockerfile']);

const HuggingFaceIcon = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 100 100" className={className} fill="currentColor">
    <path d="M50 10C27.9 10 10 27.9 10 50s17.9 40 40 40 40-17.9 40-40S72.1 10 50 10zm18.5 54.4c-1.3 1.3-3.4 1.3-4.7 0L50 50.7l-13.8 13.7c-1.3 1.3-3.4 1.3-4.7 0-1.3-1.3-1.3-3.4 0-4.7L45.3 46 31.5 32.2c-1.3-1.3-1.3-3.4 0-4.7 1.3-1.3 3.4-1.3 4.7 0L50 41.3l13.8-13.8c1.3-1.3 3.4-1.3 4.7 0 1.3 1.3 1.3 3.4 0 4.7L54.7 46l13.8 13.7c1.3 1.3 1.3 3.4 0 4.7z"/>
  </svg>
);

const buildTree = (items: GitHubItem[]): TreeNode => {
  const root: TreeNode = { name: 'root', path: '', type: 'tree', sha: '', url: '', children: {} };
  items.forEach(item => {
    const parts = item.path.split('/');
    let current = root;
    parts.forEach((part, index) => {
      if (!current.children) current.children = {};
      if (!current.children[part]) {
        current.children[part] = {
          name: part,
          path: parts.slice(0, index + 1).join('/'),
          type: index === parts.length - 1 ? (item.type === 'blob' ? 'blob' : 'tree') : 'tree',
          sha: index === parts.length - 1 ? item.sha || '' : '',
          url: index === parts.length - 1 ? item.url : '',
          children: {}
        };
      }
      current = current.children[part];
    });
  });
  return root;
};

const buildAsciiIndex = (node: TreeNode, prefix: string = '', isLast: boolean = true): string => {
  if (node.name === 'root') {
    const children = Object.values(node.children || {}) as TreeNode[];
    return children.map((child, i) => buildAsciiIndex(child, '', i === children.length - 1)).join('');
  }
  const connector = isLast ? '└── ' : '├── ';
  let result = `${prefix}${connector}${node.name}\n`;
  const childPrefix = prefix + (isLast ? '    ' : '│   ');
  const children = Object.values(node.children || {}) as TreeNode[];
  children.forEach((child, i) => { result += buildAsciiIndex(child, childPrefix, i === children.length - 1); });
  return result;
};

const formatRepoOutput = (contents: FileContent[], tree: TreeNode, format: 'txt' | 'md', details?: RepoDetails): string => {
  const sorted = sortTreeItems(contents);
  const index = buildAsciiIndex(tree);
  const headerPrefix = details?.provider === 'github' ? 'GITHUB REPOSITORY' : 'HUGGINGFACE SPACE';
  
  if (format === 'md') {
    let output = `# ${headerPrefix}: ${details?.owner}/${details?.repo}\n\n`;
    output += `## Directory Structure\n\n\`\`\`text\n${index}\n\`\`\`\n\n## Files\n`;
    sorted.forEach(file => {
      if (file.type === 'image' && file.dataUrl) {
        output += `\n### File: ${file.path}\n\n![${file.path}](${file.dataUrl})\n`;
      } else if (file.type === 'text') {
        const ext = file.path.split('.').pop() || '';
        output += `\n### File: ${file.path}\n\n\`\`\`${ext}\n${file.text}\n\`\`\`\n`;
      }
    });
    return output;
  }

  let output = `${headerPrefix}: ${details?.owner}/${details?.repo}\nSTRUCTURE:\n\n${index}\n\n`;
  sorted.forEach(file => {
    output += file.type === 'text' 
      ? `\n---\nFILE: ${file.path}\n---\n\n${file.text}\n`
      : `\n---\nFILE: ${file.path} (Image: ${file.mimeType})\n---\n`;
  });
  return output;
};

const App: React.FC = () => {
  const [repoUrl, setRepoUrl] = useState('');
  const [token, setToken] = useState(() => localStorage.getItem('repopacker_token') || '');
  const [showTokenInfo, setShowTokenInfo] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [treeData, setTreeData] = useState<TreeNode | null>(null);
  const [selection, setSelection] = useState<SelectionState>({});
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set(['']));
  const [output, setOutput] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [downloadFormat, setDownloadFormat] = useState<'txt' | 'md' | 'pdf'>('txt');
  const [activeDetails, setActiveDetails] = useState<RepoDetails | null>(null);
  
  const tokenInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { setError(null); }, [repoUrl, token]);
  useEffect(() => { localStorage.setItem('repopacker_token', token); }, [token]);

  const handleFetch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!repoUrl) return;
    setIsLoading(true);
    setError(null);
    setTreeData(null);
    setOutput('');
    
    try {
      const details = parseSourceUrl(repoUrl);
      setActiveDetails(details);
      const repoInfo = await fetchRepoInfo(details, token);
      const branch = details.ref || repoInfo.default_branch;
      const finalDetails = { ...details, ref: branch };
      setActiveDetails(finalDetails);

      const items = await fetchTree(finalDetails, branch, token);
      const root = buildTree(items);
      setTreeData(root);

      const initialSelection: SelectionState = {};
      const initialExpansion = new Set<string>(['']);
      items.forEach(item => {
        if (item.type === 'blob') {
          const ext = item.path.split('.').pop()?.toLowerCase() || '';
          initialSelection[item.path] = COMMON_EXTENSIONS.has(ext);
        } else if (item.path.split('/').length < 2) {
          initialExpansion.add(item.path);
        }
      });
      setSelection(initialSelection);
      setExpandedPaths(initialExpansion);
    } catch (err: any) {
      setError(err.message || 'Error fetching source.');
      if (err.message.includes('rate limit')) tokenInputRef.current?.focus();
    } finally {
      setIsLoading(false);
    }
  };

  const handleToggle = useCallback((path: string, isFile: boolean) => {
    setSelection(prev => {
      const newState = { ...prev };
      if (isFile) {
        newState[path] = !prev[path];
      } else {
        const childrenPaths = Object.keys(prev).filter(p => p.startsWith(path + '/'));
        const allSelected = childrenPaths.every(p => prev[p]);
        const traverseAndSelect = (node: TreeNode, val: boolean) => {
          if (node.type === 'blob') newState[node.path] = val;
          if (node.children) Object.values(node.children).forEach(c => traverseAndSelect(c, val));
        };
        const findNode = (node: TreeNode): boolean => {
          if (node.path === path) { traverseAndSelect(node, !allSelected); return true; }
          return node.children ? Object.values(node.children).some(findNode) : false;
        };
        if (treeData) findNode(treeData);
      }
      return newState;
    });
  }, [treeData]);

  const generateOutput = async () => {
    if (!treeData || !activeDetails) return;
    setIsGenerating(true);
    try {
      const filesToFetch: { path: string, url: string }[] = [];
      const traverse = (node: TreeNode) => {
        if (node.type === 'blob' && selection[node.path]) filesToFetch.push({ path: node.path, url: node.url });
        if (node.children) Object.values(node.children).forEach(traverse);
      };
      traverse(treeData);
      if (filesToFetch.length === 0) throw new Error('Select files first.');
      const contents = await fetchFiles(activeDetails.provider, filesToFetch, token, activeDetails);
      setOutput(formatRepoOutput(contents, treeData, downloadFormat === 'pdf' ? 'txt' : downloadFormat, activeDetails));
    } catch (err: any) {
      setError(err.message);
    } finally { setIsGenerating(false); }
  };

  const handleExport = () => {
    if (!output || !activeDetails) return;
    const fileName = `${activeDetails.repo}_packed.${downloadFormat}`;
    if (downloadFormat === 'pdf') {
      const doc = new jsPDF();
      const margin = 10;
      const pageWidth = doc.internal.pageSize.getWidth();
      const textLines = doc.splitTextToSize(output, pageWidth - margin * 2);
      doc.text(textLines, margin, margin);
      doc.save(fileName);
    } else {
      const blob = new Blob([output], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName; a.click(); URL.revokeObjectURL(url);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 font-sans p-4 md:p-8 selection:bg-blue-500/30">
      <div className="max-w-6xl mx-auto space-y-8 animate-in fade-in duration-700">
        <header className="flex flex-col md:flex-row md:items-center justify-between gap-6 border-b border-slate-800 pb-8">
          <div className="flex items-center gap-5">
            <div className="bg-gradient-to-br from-indigo-600 to-violet-700 p-3 rounded-2xl shadow-2xl shadow-indigo-500/20 ring-1 ring-white/10">
              <Globe className="w-10 h-10 text-white" />
            </div>
            <div>
              <h1 className="text-3xl font-extrabold tracking-tight text-white bg-clip-text text-transparent bg-gradient-to-r from-white to-slate-400">RepoPacker</h1>
              <p className="text-slate-500 text-sm font-medium flex items-center gap-2 mt-1">
                <span className="w-2.5 h-2.5 bg-indigo-500 rounded-full animate-pulse"></span>
                GitHub & Hugging Face Context Generator
              </p>
            </div>
          </div>
          
          <div className="flex items-center gap-4">
             <div className={`relative group transition-all ${error?.includes('limit') ? 'ring-2 ring-red-500/50 rounded-xl animate-pulse' : ''}`}>
                <Key className={`absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 ${error?.includes('limit') ? 'text-red-400' : 'text-slate-500'}`} />
                <input 
                  ref={tokenInputRef}
                  type="password"
                  placeholder={error?.includes('limit') ? "Enter Token to Fix Limit" : "Access Token (optional)"}
                  className={`bg-slate-900/50 border border-slate-800 rounded-xl pl-10 pr-10 py-2.5 text-sm w-64 focus:outline-none focus:ring-2 focus:ring-blue-500/50 transition-all text-slate-300 backdrop-blur-md ${error?.includes('limit') ? 'placeholder:text-red-400/50' : ''}`}
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                />
                <button onMouseEnter={() => setShowTokenInfo(true)} onMouseLeave={() => setShowTokenInfo(false)} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-600 hover:text-slate-400">
                  <Info className="w-4 h-4" />
                </button>
                {showTokenInfo && (
                  <div className="absolute top-full right-0 mt-4 p-5 bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl z-50 w-80 text-xs text-slate-400 backdrop-blur-xl animate-in zoom-in-95">
                    <p className="font-bold mb-2 text-indigo-400 uppercase flex items-center gap-2"><ShieldCheck className="w-3 h-3"/> Rate Limits & Auth</p>
                    <p>Provide a Personal Access Token to increase GitHub limit to 5000 req/hr. Tokens are saved in your browser's local storage.</p>
                  </div>
                )}
             </div>
          </div>
        </header>

        <section className="bg-slate-900/40 p-1 rounded-2xl border border-slate-800 shadow-2xl">
          <form onSubmit={handleFetch} className="flex flex-col md:flex-row gap-2">
            <div className="flex-1 relative group p-2">
              <Search className="absolute left-6 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-600 group-focus-within:text-indigo-500" />
              <input 
                type="text" 
                placeholder="Paste URL here..."
                className="w-full bg-slate-950/50 border border-slate-800 rounded-xl pl-14 pr-6 py-4 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 transition-all text-slate-200"
                value={repoUrl}
                onChange={(e) => setRepoUrl(e.target.value)}
              />
            </div>
            <button type="submit" disabled={isLoading} className="m-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-bold px-10 py-4 rounded-xl flex items-center justify-center gap-3 transition-all active:scale-95 shadow-lg shadow-indigo-500/20">
              {isLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : <ChevronRight className="w-5 h-5" />}
              Fetch Source
            </button>
          </form>
          {error && (
            <div className="mx-4 mb-4 p-5 bg-red-950/20 border border-red-500/30 rounded-2xl flex flex-col gap-3 text-red-400 animate-in slide-in-from-top-2">
              <div className="flex items-center gap-3">
                <AlertCircle className="w-5 h-5 shrink-0" />
                <p className="text-sm font-bold uppercase tracking-wide">Action Required</p>
              </div>
              <p className="text-sm font-medium opacity-90 leading-relaxed">{error}</p>
              {error.includes('rate limit') && (
                <div className="flex flex-wrap gap-4 mt-1 border-t border-red-500/10 pt-3">
                  <a 
                    href="https://github.com/settings/tokens/new?description=RepoPacker&scopes=repo" 
                    target="_blank" 
                    rel="noopener noreferrer"
                    className="text-[10px] font-bold bg-red-500/20 hover:bg-red-500/30 px-4 py-2 rounded-lg flex items-center gap-2 transition-all border border-red-500/20"
                  >
                    <ExternalLink className="w-3 h-3" />
                    GENERATE TOKEN NOW
                  </a>
                  <p className="text-[10px] italic opacity-60 flex items-center">
                    * Tokens are only sent to GitHub/HF APIs.
                  </p>
                </div>
              )}
            </div>
          )}
        </section>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 h-[750px]">
          <section className="bg-slate-900/20 rounded-3xl border border-slate-800/60 flex flex-col overflow-hidden shadow-2xl">
            <div className="p-5 border-b border-slate-800 flex items-center justify-between bg-slate-900/60 backdrop-blur-2xl">
              <div className="flex items-center gap-3">
                {activeDetails?.provider === 'huggingface' ? <HuggingFaceIcon className="w-5 h-5 text-amber-400" /> : <Github className="w-5 h-5 text-indigo-400" />}
                <h2 className="text-xs font-black text-slate-400 uppercase tracking-widest">Source Explorer</h2>
              </div>
              {treeData && (
                <div className="flex items-center gap-2">
                  <select value={downloadFormat} onChange={(e) => setDownloadFormat(e.target.value as any)} className="bg-slate-950 border border-slate-800 text-[10px] font-bold rounded-lg px-2 py-1 text-slate-400 uppercase cursor-pointer focus:ring-1 ring-indigo-500/50">
                    <option value="txt">.txt</option>
                    <option value="md">.md</option>
                    <option value="pdf">.pdf</option>
                  </select>
                  <button onClick={generateOutput} disabled={isGenerating} className="bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-[10px] font-black px-4 py-1.5 rounded-lg flex items-center gap-2 transition-all active:scale-95 shadow-md shadow-emerald-900/20">
                    {isGenerating ? <Loader2 className="w-3 h-3 animate-spin" /> : 'PACK REPO'}
                  </button>
                </div>
              )}
            </div>
            <div className="flex-1 overflow-y-auto p-6 custom-scrollbar bg-slate-950/20">
              {treeData ? (
                <div className="space-y-0.5">
                  {(Object.values(treeData.children || {}) as TreeNode[]).map(node => (
                    <FileTree key={node.path} node={node} selection={selection} onToggle={handleToggle} expandedPaths={expandedPaths} onToggleExpand={(p) => setExpandedPaths(prev => {
                      const next = new Set(prev);
                      if (next.has(p)) next.delete(p); else next.add(p);
                      return next;
                    })} />
                  ))}
                </div>
              ) : (
                <div className="h-full flex flex-col items-center justify-center opacity-10">
                  <FileCode className="w-20 h-20 mb-4" />
                  <p className="text-[10px] font-bold tracking-widest uppercase">Select source above</p>
                </div>
              )}
            </div>
          </section>

          <section className="bg-slate-900/20 rounded-3xl border border-slate-800/60 flex flex-col overflow-hidden shadow-2xl">
            <div className="p-5 border-b border-slate-800 flex items-center justify-between bg-slate-900/60 backdrop-blur-2xl">
              <div className="flex items-center gap-3">
                <Type className="w-5 h-5 text-emerald-500" />
                <h2 className="text-xs font-black text-slate-400 uppercase tracking-widest">Output Preview</h2>
              </div>
              {output && (
                <div className="flex items-center gap-3">
                  <button 
                    onClick={() => navigator.clipboard.writeText(output)} 
                    className="p-2 bg-slate-900 rounded-xl text-slate-500 hover:text-white border border-slate-800/50 hover:bg-slate-800 transition-colors shadow-sm"
                    title="Copy to Clipboard"
                  >
                    <Copy className="w-5 h-5" />
                  </button>
                  <button 
                    onClick={handleExport}
                    className="bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-black px-5 py-2.5 rounded-xl flex items-center gap-2.5 transition-all shadow-lg shadow-blue-500/20 active:scale-95 group"
                  >
                    <Download className="w-4 h-4 transition-transform group-hover:-translate-y-0.5" />
                    EXPORT {downloadFormat.toUpperCase()}
                  </button>
                </div>
              )}
            </div>
            <div className="flex-1 overflow-hidden relative bg-slate-950/60">
              {output ? (
                <textarea readOnly className="w-full h-full bg-transparent p-8 font-mono text-[11px] text-slate-500 resize-none focus:outline-none custom-scrollbar leading-relaxed" value={output} />
              ) : (
                <div className="h-full flex flex-col items-center justify-center opacity-10">
                  <ImageIcon className="w-20 h-20 mb-4" />
                  <p className="text-[10px] font-bold tracking-widest uppercase">No output yet</p>
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};

export default App;
