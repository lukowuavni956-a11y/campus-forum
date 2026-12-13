import { createContext, useContext } from 'react';
import type { ReactNode } from 'react';
import type { User } from '@lib/types/user';

// 保留原 UserContext 供个人主页 (user/[id]) 传递目标用户信息
type UserContextType = {
  user: User | null;
  loading: boolean;
};

export const UserContext = createContext<UserContextType | null>(null);

type UserContextProviderProps = {
  value: UserContextType;
  children: ReactNode;
};

export function UserContextProvider({
  value,
  children
}: UserContextProviderProps): JSX.Element {
  return <UserContext.Provider value={value}>{children}</UserContext.Provider>;
}

export function useUser(): UserContextType {
  const context = useContext(UserContext);

  if (!context)
    throw new Error('useUser must be used within an UserContextProvider');

  return context;
}

// 兼容与重导出自托管 AuthContext，支持通过 user-context 引入认证功能
export {
  AuthContext,
  AuthContextProvider,
  useAuth
} from './auth-context';
export type {
  AuthStatus,
  AuthContextType,
  Step1RegisterData,
  Step2RegisterData
} from './auth-context';
