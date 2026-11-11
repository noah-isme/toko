/**
 * Authentication API Service
 */
import { ApiClientError, apiClient, setAccessToken } from '../apiClient';
import type {
  ApiResponse,
  RegisterRequest,
  LoginRequest,
  AuthResponse,
  RefreshTokenResponse,
  User,
  ForgotPasswordRequest,
  ResetPasswordRequest,
  VerifyEmailRequest,
  ResendVerificationRequest,
  UpdateProfileRequest,
  MessageResponse,
  SessionInfo,
} from '../types';

export const authApi = {
  /**
   * Register a new user.
   *
   * The API answers 201 `{ data: User }` with no tokens, so we log in right
   * after. If that follow-up login fails the account still exists; callers get
   * a `REGISTERED_LOGIN_FAILED` error and should send the user to /login.
   */
  async register(data: RegisterRequest): Promise<AuthResponse> {
    await apiClient<ApiResponse<User>>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    try {
      return await this.login({ email: data.email, password: data.password });
    } catch (cause) {
      const status = cause instanceof ApiClientError ? cause.status : 0;
      const error = new ApiClientError(
        'Akun berhasil dibuat, silakan masuk.',
        'REGISTERED_LOGIN_FAILED',
        status,
        { email: data.email },
      );
      (error as Error & { cause?: unknown }).cause = cause;
      throw error;
    }
  },

  /**
   * Login with email and password
   */
  async login(data: LoginRequest): Promise<AuthResponse> {
    const response = await apiClient<ApiResponse<AuthResponse>>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    setAccessToken(response.data.accessToken);
    return response.data;
  },

  /**
   * Refresh access token using refresh token cookie
   */
  async refresh(): Promise<RefreshTokenResponse> {
    const response = await apiClient<ApiResponse<RefreshTokenResponse>>('/auth/refresh', {
      method: 'POST',
    });
    setAccessToken(response.data.accessToken);
    return response.data;
  },

  /**
   * Logout current user
   */
  async logout(): Promise<void> {
    await apiClient('/auth/logout', {
      method: 'POST',
      requiresAuth: true,
    });
    setAccessToken(null);
  },

  /**
   * Get current authenticated user
   */
  async getCurrentUser(): Promise<User> {
    const response = await apiClient<ApiResponse<User>>('/auth/me', {
      method: 'GET',
      requiresAuth: true,
    });
    return response.data;
  },

  /**
   * Request password reset email
   */
  async forgotPassword(data: ForgotPasswordRequest): Promise<MessageResponse | void> {
    const response = await apiClient<ApiResponse<MessageResponse> | void>('/auth/password/forgot', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return response?.data;
  },

  /**
   * Reset password with token
   */
  async resetPassword(data: ResetPasswordRequest): Promise<MessageResponse | void> {
    const response = await apiClient<ApiResponse<MessageResponse> | void>('/auth/password/reset', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return response?.data;
  },

  /**
   * Verify email address with token
   */
  async verifyEmail(data: VerifyEmailRequest): Promise<MessageResponse> {
    const response = await apiClient<ApiResponse<MessageResponse>>('/auth/email/verify', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return response.data;
  },

  /**
   * Resend verification email
   */
  async resendVerification(data: ResendVerificationRequest): Promise<MessageResponse> {
    const response = await apiClient<ApiResponse<MessageResponse>>('/auth/email/resend', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return response.data;
  },

  /**
   * Update current user profile
   */
  async updateProfile(data: UpdateProfileRequest): Promise<User> {
    const response = await apiClient<ApiResponse<User>>('/users/me', {
      method: 'PATCH',
      body: JSON.stringify(data),
      requiresAuth: true,
    });
    return response.data;
  },

  /**
   * Get active sessions for current user
   */
  async getSessions(): Promise<SessionInfo[]> {
    const response = await apiClient<ApiResponse<SessionInfo[]>>('/auth/sessions', {
      method: 'GET',
      requiresAuth: true,
    });
    return response.data;
  },

  /**
   * Revoke every session of the current user, this one included
   * (`204 No Content`; the backend also clears the refresh cookie).
   */
  async logoutAllSessions(): Promise<void> {
    await apiClient<void>('/auth/logout/all', {
      method: 'POST',
      requiresAuth: true,
    });
  },
};
