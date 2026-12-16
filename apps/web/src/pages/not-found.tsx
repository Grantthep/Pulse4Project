import { Link } from 'react-router';
import { AuthLayout } from '../components/AuthLayout';

export function NotFoundPage() {
  return (
    <AuthLayout
      title="Page not found"
      subtitle="The page you're looking for doesn't exist or you don't have access to it."
    >
      <Link to="/" className="text-sm text-accent hover:underline">
        Go to CloudPulse
      </Link>
    </AuthLayout>
  );
}
