import { useJobSession } from '../session.tsx';
import './payment-log.css';

export function PaymentLog() {
  const { view } = useJobSession();
  return (
    <section className="panel area-payment-log payment-log" data-testid="payment-log" data-status={view.status ?? ''}>
      <h2>Payments</h2>
    </section>
  );
}
