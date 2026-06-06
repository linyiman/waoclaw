import { store } from '../store';
import { setAuthLoading, setLoggedIn, setLoggedOut, updateQuota, setProfileSummary } from '../store/slices/authSlice';
import type { UserProfile, UserQuota } from '../store/slices/authSlice';
import { setServerModels, clearServerModels } from '../store/slices/modelSlice';
import type { Model } from '../store/slices/modelSlice';
import { AuthCacheKey, type AuthSessionSnapshot } from './authCache';

class AuthService {
  private unsubCallback: (() => void) | null = null;
  private unsubQuotaChanged: (() => void) | null = null;
  private unsubWindowState: (() => void) | null = null;
  private lastRefreshTime = 0;

  /**
   * Initialize: try to restore login state from persisted token.
   */
  async init() {
    // Clean up any existing listeners to prevent stacking on repeated init()
    this.destroy();

    store.dispatch(setAuthLoading(true));
    try {
      const result = await window.electron.auth.getUser();
      if (result.success && result.user) {
        const quota = result.quota || this.buildDefaultQuota();
        store.dispatch(setLoggedIn({ user: result.user, quota }));
        await this.persistSessionSnapshot(result.user, quota);
        await this.loadServerModels();
      } else {
        await this.restoreFromLocalSnapshotOrLogout();
      }
    } catch {
      await this.restoreFromLocalSnapshotOrLogout();
    }

    // Listen for OAuth callback from protocol handler
    this.unsubCallback = window.electron.auth.onCallback(async ({ code }) => {
      await this.handleCallback(code);
    });

    // Listen for quota changes (e.g. after cowork session using server model)
    this.unsubQuotaChanged = window.electron.auth.onQuotaChanged(() => {
      this.refreshQuota();
      this.loadServerModels();
    });

    // Refresh quota and models when Electron window gains focus — user may have purchased on portal
    this.unsubWindowState = window.electron.window.onStateChanged((state) => {
      if (state.isFocused && store.getState().auth.isLoggedIn) {
        const now = Date.now();
        if (now - this.lastRefreshTime > 30_000) {
          this.lastRefreshTime = now;
          this.refreshQuota();
          this.loadServerModels();
        }
      }
    });
  }

  /**
   * Initiate login (opens system browser).
   */
  async login() {
    const loginUrl = await this.fetchLoginUrl();
    await window.electron.auth.login(loginUrl);
  }

  /**
   * Fetch login URL from overmind, fallback to server base + /login.
   */
  private async fetchLoginUrl(): Promise<string> {
    const { getLoginOvermindUrl } = await import('./endpoints');
    const url = getLoginOvermindUrl();
    try {
      const response = await window.electron.api.fetch({
        url,
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      if (response.ok && typeof response.data === 'object' && response.data !== null) {
        const value = (response.data as any)?.data?.value;
        if (typeof value === 'string' && value.trim()) {
          return value.trim();
        }
      }
    } catch (e) {
      console.error('[Auth] Failed to fetch login URL from overmind:', e);
    }
    // Fallback: let main process use its server base URL
    return '';
  }

  /**
   * Handle OAuth callback with auth code.
   */
  async handleCallback(code: string) {
    try {
      const result = await window.electron.auth.exchange(code);
      if (result.success && result.user) {
        const quota = result.quota || this.buildDefaultQuota();
        store.dispatch(setLoggedIn({ user: result.user, quota }));
        await this.persistSessionSnapshot(result.user, quota);
        await this.loadServerModels();
      }
    } catch (e) {
      console.error('Auth callback failed:', e);
    }
  }

  /**
   * Logout.
   */
  async logout() {
    await window.electron.wsDisconnect();
    await window.electron.auth.logout();
    await this.clearSessionSnapshot();
    store.dispatch(setLoggedOut());
    store.dispatch(clearServerModels());
  }

  /**
   * Refresh quota information.
   */
  async refreshQuota() {
    try {
      const result = await window.electron.auth.getQuota();
      if (result.success) {
        store.dispatch(updateQuota(result.quota));
      }
    } catch {
      // ignore
    }
  }

  /**
   * Fetch profile summary (credits breakdown).
   */
  async fetchProfileSummary() {
    try {
      const result = await window.electron.auth.getProfileSummary();
      if (result.success && result.data) {
        store.dispatch(setProfileSummary(result.data));
      }
    } catch {
      // ignore
    }
  }

  /**
   * Get current access token (for proxy API calls).
   */
  async getAccessToken(): Promise<string | null> {
    try {
      return await window.electron.auth.getAccessToken();
    } catch {
      return null;
    }
  }

  destroy() {
    this.unsubCallback?.();
    this.unsubCallback = null;
    this.unsubQuotaChanged?.();
    this.unsubQuotaChanged = null;
    this.unsubWindowState?.();
    this.unsubWindowState = null;
  }

  /**
   * Load available models from server and dispatch to store.
   */
  private async loadServerModels() {
    try {
      const modelsResult = await window.electron.auth.getModels();
      if (modelsResult.success && modelsResult.models) {
        const serverModels: Model[] = modelsResult.models.map((m: { modelId: string; modelName: string; provider: string; apiFormat: string; supportsImage?: boolean }) => ({
          id: m.modelId,
          name: m.modelName,
          provider: m.provider,
          providerKey: 'WaoClawAI-server',
          isServerModel: true,
          serverApiFormat: m.apiFormat,
          supportsImage: m.supportsImage ?? false,
        }));
        store.dispatch(setServerModels(serverModels));
      }
    } catch {
      // ignore — server models are optional
    }
  }

  private buildDefaultQuota(): UserQuota {
    return {
      planName: 'free',
      subscriptionStatus: 'free',
      creditsLimit: 0,
      creditsUsed: 0,
      creditsRemaining: 0,
    };
  }

  private async persistSessionSnapshot(user: UserProfile, quota: UserQuota) {
    try {
      const snapshot: AuthSessionSnapshot = {
        user,
        quota,
        updatedAt: Date.now(),
      };
      await window.electron.store.set(AuthCacheKey.SessionSnapshot, snapshot);
    } catch {
      // ignore
    }
  }

  private async clearSessionSnapshot() {
    try {
      await window.electron.store.remove(AuthCacheKey.SessionSnapshot);
    } catch {
      // ignore
    }
  }

  private async restoreFromLocalSnapshotOrLogout() {
    const [tokens, snapshot] = await Promise.all([
      this.readStoredTokens(),
      this.readSessionSnapshot(),
    ]);

    if (tokens?.accessToken && snapshot?.user && snapshot?.quota) {
      store.dispatch(setLoggedIn({ user: snapshot.user, quota: snapshot.quota }));
      return;
    }

    store.dispatch(setLoggedOut());
  }

  private async readStoredTokens(): Promise<{ accessToken?: string; refreshToken?: string } | null> {
    try {
      const raw = await window.electron.store.get('auth_tokens');
      if (!raw || typeof raw !== 'object') return null;
      return raw as { accessToken?: string; refreshToken?: string };
    } catch {
      return null;
    }
  }

  private async readSessionSnapshot(): Promise<AuthSessionSnapshot | null> {
    try {
      const raw = await window.electron.store.get(AuthCacheKey.SessionSnapshot);
      if (!raw || typeof raw !== 'object') return null;
      const user = (raw as AuthSessionSnapshot).user;
      const quota = (raw as AuthSessionSnapshot).quota;
      if (!user || !quota) return null;
      return raw as AuthSessionSnapshot;
    } catch {
      return null;
    }
  }
}

export const authService = new AuthService();
