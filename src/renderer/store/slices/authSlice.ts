import { createSlice, PayloadAction } from '@reduxjs/toolkit';

export interface UserProfile {
  userId: string;
  phone: string;
  nickname: string;
  avatarUrl: string;
}

export interface ConnectedGroup {
  no?: string;
  name?: string;
  ws_server?: string;
  created_at?: string;
  last_ping_at?: string;
  status?: {
    code?: string;
    value?: string;
  };
}

export interface UserQuota {
  planName: string;           // "免费", "标准", "进阶", "专业"
  subscriptionStatus: string; // "free" | "active"
  creditsLimit: number;       // total credits limit
  creditsUsed: number;        // credits used
  creditsRemaining: number;   // credits remaining
  token?: string;
  expire?: string;
  accessKey?: string;
  connectedGroup?: ConnectedGroup;
}

export interface CreditItem {
  type: 'subscription' | 'boost' | 'free';
  label: string;
  labelEn: string;
  creditsRemaining: number;
  expiresAt: string | null;
}

export interface ProfileSummary {
  id: number;
  nickname: string;
  avatarUrl: string | null;
  totalCreditsRemaining: number;
  creditItems: CreditItem[];
}

interface AuthState {
  isLoggedIn: boolean;
  isLoading: boolean;
  user: UserProfile | null;
  quota: UserQuota | null;
  profileSummary: ProfileSummary | null;
}

const initialState: AuthState = {
  isLoggedIn: false,
  isLoading: true,
  user: null,
  quota: null,
  profileSummary: null,
};

const authSlice = createSlice({
  name: 'auth',
  initialState,
  reducers: {
    setAuthLoading(state, action: PayloadAction<boolean>) {
      state.isLoading = action.payload;
    },
    setLoggedIn(state, action: PayloadAction<{ user: UserProfile; quota: UserQuota }>) {
      state.isLoggedIn = true;
      state.isLoading = false;
      state.user = action.payload.user;
      state.quota = action.payload.quota;
    },
    setLoggedOut(state) {
      state.isLoggedIn = false;
      state.isLoading = false;
      state.user = null;
      state.quota = null;
      state.profileSummary = null;
    },
    updateQuota(state, action: PayloadAction<UserQuota>) {
      state.quota = action.payload;
    },
    setAccessKey(state, action: PayloadAction<string>) {
      if (!state.quota) {
        state.quota = {
          planName: 'custom',
          subscriptionStatus: 'active',
          creditsLimit: 0,
          creditsUsed: 0,
          creditsRemaining: 0,
        };
      }
      state.quota.accessKey = action.payload;
    },
    setConnectedGroup(state, action: PayloadAction<{ accessKey: string; group: ConnectedGroup }>) {
      if (!state.quota) {
        state.quota = {
          planName: 'custom',
          subscriptionStatus: 'active',
          creditsLimit: 0,
          creditsUsed: 0,
          creditsRemaining: 0,
        };
      }
      state.quota.accessKey = action.payload.accessKey;
      state.quota.connectedGroup = action.payload.group;
    },
    clearConnectedGroup(state) {
      if (state.quota) {
        state.quota.accessKey = undefined;
        state.quota.connectedGroup = undefined;
      }
    },
    setProfileSummary(state, action: PayloadAction<ProfileSummary>) {
      state.profileSummary = action.payload;
    },
    updateUserProfile(state, action: PayloadAction<Partial<UserProfile>>) {
      if (state.user) {
        state.user = { ...state.user, ...action.payload };
      }
    },
  },
});

export const { setAuthLoading, setLoggedIn, setLoggedOut, updateQuota, setAccessKey, setConnectedGroup, clearConnectedGroup, setProfileSummary, updateUserProfile } = authSlice.actions;
export default authSlice.reducer;
