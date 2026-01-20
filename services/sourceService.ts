
import { GitHubItem, RepoDetails, FileContent, ProviderType } from '../types';

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'ico']);

export const parseSourceUrl = (url: string): RepoDetails => {
  const cleanUrl = url.replace(/\/$/, '');
  
  const ghMatch = cleanUrl.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)(\/tree\/([^/]+)(\/(.+))?)?$/);
  if (ghMatch) {
    return {
      provider: 'github',
      owner: ghMatch[1],
      repo: ghMatch[2],
      ref: ghMatch[4],
      path: ghMatch[6]
    };
  }

  const hfMatch = cleanUrl.match(/^https:\/\/huggingface\.co\/spaces\/([^/]+)\/([^/]+)(\/tree\/([^/]+)(\/(.+))?)?$/);
  if (hfMatch) {
    return {
      provider: 'huggingface',
      owner: hfMatch[1],
      repo: hfMatch[2],
      ref: hfMatch[4] || 'main',
      path: hfMatch[6]
    };
  }

  throw new Error('Invalid URL. Supported: GitHub or Hugging Face Spaces.');
};

const getHeaders = (provider: ProviderType, token?: string) => {
  const headers: Record<string, string> = {};
  if (provider === 'github') {
    headers['Accept'] = 'application/vnd.github+json';
    if (token) headers['Authorization'] = `token ${token.trim()}`;
  } else {
    if (token) headers['Authorization'] = `Bearer ${token.trim()}`;
  }
  return headers;
};

const handleResponseError = async (response: Response, provider: string) => {
  if (response.status === 403) {
    const remaining = response.headers.get('X-RateLimit-Remaining');
    if (remaining === '0') {
      const resetTime = response.headers.get('X-RateLimit-Reset');
      const waitMinutes = resetTime 
        ? Math.ceil((parseInt(resetTime) * 1000 - Date.now()) / 60000)
        : 60;
      throw new Error(`${provider}: API rate limit exceeded. Wait ~${waitMinutes} min or provide a Personal Access Token to continue.`);
    }
    throw new Error(`${provider}: Access Forbidden (403). Check your token permissions.`);
  }
  if (response.status === 401) throw new Error(`${provider}: Unauthorized (401). Invalid token.`);
  if (response.status === 404) throw new Error(`${provider}: Repository or branch not found (404).`);
  throw new Error(`${provider} error: ${response.status}`);
};

export const fetchRepoInfo = async (details: RepoDetails, token?: string) => {
  const providerName = details.provider === 'github' ? 'GitHub' : 'HuggingFace';
  const url = details.provider === 'github' 
    ? `https://api.github.com/repos/${details.owner}/${details.repo}`
    : `https://huggingface.co/api/spaces/${details.owner}/${details.repo}`;

  const response = await fetch(url, { headers: getHeaders(details.provider, token) });
  if (!response.ok) await handleResponseError(response, providerName);
  
  const data = await response.json();
  return { default_branch: data.default_branch || data.sha || 'main' };
};

export const fetchTree = async (details: RepoDetails, shaOrBranch: string, token?: string): Promise<GitHubItem[]> => {
  if (details.provider === 'github') {
    const response = await fetch(`https://api.github.com/repos/${details.owner}/${details.repo}/git/trees/${shaOrBranch}?recursive=1`, {
      headers: getHeaders('github', token)
    });
    if (!response.ok) await handleResponseError(response, 'GitHub');
    const data = await response.json();
    return data.tree;
  } else {
    const response = await fetch(`https://huggingface.co/api/spaces/${details.owner}/${details.repo}/tree/${shaOrBranch}?recursive=true`, {
      headers: getHeaders('huggingface', token)
    });
    if (!response.ok) await handleResponseError(response, 'HuggingFace');
    const data = await response.json();
    return data.map((item: any) => ({
      path: item.path,
      type: item.type === 'directory' ? 'tree' : 'blob',
      url: `https://huggingface.co/spaces/${details.owner}/${details.repo}/raw/${shaOrBranch}/${item.path}`,
      sha: item.oid || item.path
    }));
  }
};

export const fetchFiles = async (
  provider: ProviderType, 
  files: { url: string; path: string }[], 
  token?: string,
  details?: RepoDetails
): Promise<FileContent[]> => {
  return await Promise.all(
    files.map(async (file) => {
      const ext = file.path.split('.').pop()?.toLowerCase() || '';
      const isImage = IMAGE_EXTENSIONS.has(ext);
      
      let fetchUrl = file.url;
      let headers = getHeaders(provider, token);

      if (provider === 'github' && details) {
        const branch = details.ref || 'main';
        fetchUrl = `https://raw.githubusercontent.com/${details.owner}/${details.repo}/${branch}/${file.path}`;
      }

      const response = await fetch(fetchUrl, { headers });
      
      if (!response.ok) {
        if (provider === 'github') {
          headers['Accept'] = 'application/vnd.github.v3.raw';
          const apiResp = await fetch(file.url, { headers });
          if (apiResp.ok) return processResponse(apiResp, file, isImage);
        }
        throw new Error(`Failed to load: ${file.path}`);
      }
      return processResponse(response, file, isImage);
    })
  );
};

async function processResponse(response: Response, file: any, isImage: boolean): Promise<FileContent> {
  if (isImage) {
    const blob = await response.blob();
    const dataUrl = await new Promise<string>((res) => {
      const reader = new FileReader();
      reader.onloadend = () => res(reader.result as string);
      reader.readAsDataURL(blob);
    });
    return { ...file, type: 'image', dataUrl, mimeType: blob.type };
  } else {
    const text = await response.text();
    return { ...file, type: 'text', text };
  }
}

export const sortTreeItems = <T extends { path: string }>(items: T[]): T[] => {
  return [...items].sort((a, b) => {
    const aParts = a.path.split('/');
    const bParts = b.path.split('/');
    const minLen = Math.min(aParts.length, bParts.length);
    for (let i = 0; i < minLen; i++) {
      if (aParts[i] !== bParts[i]) {
        const aIsDeep = i < aParts.length - 1;
        const bIsDeep = i < bParts.length - 1;
        if (aIsDeep && !bIsDeep) return -1;
        if (!aIsDeep && bIsDeep) return 1;
        return aParts[i].localeCompare(bParts[i]);
      }
    }
    return aParts.length - bParts.length;
  });
};
