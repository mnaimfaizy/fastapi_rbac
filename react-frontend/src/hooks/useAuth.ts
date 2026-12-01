import { useAppSelector, useAppDispatch } from '../store/hooks';
import { loginUser, logoutUser } from '../store/slices/authSlice';

/**
 * Custom hook for authentication management
 * Provides easy access to auth state and functions
 */
export const useAuth = () => {
  const dispatch = useAppDispatch();
  const { user, isAuthenticated, accessToken, isLoading, error } =
    useAppSelector((state) => state.auth);

  const login = async (credentials: { email: string; password: string }) => {
    return dispatch(loginUser(credentials));
  };

  const logout = () => {
    dispatch(logoutUser());
  };

  return {
    user,
    isAuthenticated,
    accessToken,
    loading: isLoading,
    error,
    login,
    logout,
  };
};

export default useAuth;
