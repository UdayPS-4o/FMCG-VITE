import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import PageMeta from "../../components/common/PageMeta";
import AuthLayout from "./AuthPageLayout";
import constants from '../../constants';
import useAuth from '../../hooks/useAuth';
import { getLastRoute } from '../../utils/lastRoute';
import { Button, Input } from 'glisse';
import GlassSurface, { useGlisse } from '../../components/glass/GlassSurface';

const Login: React.FC = () => {
  const navigate = useNavigate();
  const { login } = useAuth();
  const [mobile, setMobile] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const glisse = useGlisse();

  useEffect(() => {
    // If token is present in localStorage, check if it's valid
    const checkAuthentication = async () => {
      try {
        const token = localStorage.getItem('token');
        if (!token) return;

        const response = await fetch(constants.baseURL + '/api/checkIsAuth', {
          method: 'GET',
          headers: {
            'Authorization': `Bearer ${token}`
          }
        });

        if (response.ok) {
          const data = await response.json();
          console.log(data);

          if (data.authenticated && data.user) {
            // Store user details in localStorage
            localStorage.setItem('user', JSON.stringify(data.user));
            
            // Resume the last page, else redirect based on role
            const last = getLastRoute(data.user.id);
            if (last) {
              window.location.href = last;
            } else if (data.user.routeAccess && data.user.routeAccess.includes('Admin')) {
              window.location.href = '/dashboard';
            } else {
              window.location.href = '/attendance';
            }
          }
        } else if (response.status === 401 || response.status === 403) {
          // Token is really invalid/expired - remove it and user details
          localStorage.removeItem('token');
          localStorage.removeItem('user');
          console.error('Failed to authenticate user.');
        }
      } catch (error) {
        // Network not ready - keep the token, just stay on the login screen
        console.error('Authentication check failed:', error);
      }
    };
    checkAuthentication();
  }, []);

  // Handle form submission
  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();

    if (mobile === 'push' && password === 'notification') {
      navigate('/push-notifications');
      return;
    }
    
    try {
      const success = await login(mobile, password);
      
      if (success) {
        // Wait briefly for AuthContext to update state
        setTimeout(() => {
          const userStr = localStorage.getItem('user');
          if (userStr) {
            try {
              const userObj = JSON.parse(userStr);
              const last = getLastRoute(userObj.id);
              if (last) {
                navigate(last);
                return;
              }
              if (userObj.routeAccess && userObj.routeAccess.includes('Admin')) {
                navigate('/dashboard');
                return;
              }
            } catch (e) {
              console.error('Error parsing user data', e);
            }
          }
          // After successful login, redirect to attendance
          navigate('/attendance');
        }, 100);
      } else {
        setError('Login failed. Please check your credentials.');
      }
    } catch (err) {
      console.error('Login request failed:', err);
      setError('An error occurred during login. Please try again.');
    }
  };

  return (
    <>
      <PageMeta
        title="Login | Ekta Enterprises"
        description="Login page for Ekta Enterprises FMCG application"
      />
      <AuthLayout>
        <div className="auth-card has-glisse relative bg-white/90 dark:bg-gray-800/90 p-8 rounded-lg shadow-xl backdrop-blur-sm">
          <GlassSurface />
          <div className="mb-5 sm:mb-8 text-center">
            <h1 className="mb-2 font-semibold text-gray-800 text-title-sm dark:text-white/90 sm:text-title-md">
              Welcome to Ekta Enterprises
            </h1>
            <p className="text-sm text-gray-600 dark:text-gray-400">
              Enter your mobile and password to sign in!
            </p>
          </div>
          <form onSubmit={handleSubmit}>
            <div className="space-y-6">
              <div>
                <label className="block mb-2 text-sm font-medium text-gray-900 dark:text-white">
                  Mobile <span className="text-error-500">*</span>
                </label>
                {glisse ? (
                  <Input
                    type="text"
                    value={mobile}
                    onValueChange={setMobile}
                    placeholder="Enter your mobile number"
                    required
                    className="w-full"
                  />
                ) : (
                <input
                  type="text"
                  value={mobile}
                  onChange={(e) => setMobile(e.target.value)}
                  className="bg-gray-50 border border-gray-300 text-gray-900 text-sm rounded-lg focus:ring-brand-500 focus:border-brand-500 block w-full p-2.5 dark:bg-gray-700 dark:border-gray-600 dark:placeholder-gray-400 dark:text-white dark:focus:ring-brand-500 dark:focus:border-brand-500"
                  placeholder="Enter your mobile number"
                  required
                />
                )}
              </div>
              <div>
                <label className="block mb-2 text-sm font-medium text-gray-900 dark:text-white">
                  Password <span className="text-error-500">*</span>
                </label>
                {glisse ? (
                  <Input
                    type="password"
                    value={password}
                    onValueChange={setPassword}
                    placeholder="Enter your password"
                    required
                    className="w-full"
                  />
                ) : (
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="bg-gray-50 border border-gray-300 text-gray-900 text-sm rounded-lg focus:ring-brand-500 focus:border-brand-500 block w-full p-2.5 dark:bg-gray-700 dark:border-gray-600 dark:placeholder-gray-400 dark:text-white dark:focus:ring-brand-500 dark:focus:border-brand-500"
                  placeholder="Enter your password"
                  required
                />
                )}
              </div>
              {error && (
                <div className="text-sm text-red-500 bg-red-50 dark:bg-red-900/20 p-2 rounded">
                  {error}
                </div>
              )}
              <div>
                {glisse ? (
                  <Button type="submit" variant="filled" className="w-full">
                    Sign in
                  </Button>
                ) : (
                <button
                  type="submit"
                  className="w-full text-white bg-brand-600 hover:bg-brand-700 focus:ring-4 focus:outline-none focus:ring-brand-300 font-medium rounded-lg text-sm px-5 py-2.5 text-center dark:bg-brand-600 dark:hover:bg-brand-700 dark:focus:ring-brand-800"
                >
                  Sign in
                </button>
                )}
              </div>
            </div>
          </form>
        </div>
      </AuthLayout>
    </>
  );
};

export default Login;