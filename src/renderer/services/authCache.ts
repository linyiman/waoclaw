import type { UserProfile, UserQuota } from '../store/slices/authSlice';

export const AuthCacheKey = {
  SessionSnapshot: 'auth_session_snapshot',
} as const;

export type AuthSessionSnapshot = {
  user: UserProfile;
  quota: UserQuota;
  updatedAt: number;
};
