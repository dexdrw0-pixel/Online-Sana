import { useTranslation } from 'react-i18next';
import ServicesManager from '../components/ServicesManager';

export default function Services() {
  const { t } = useTranslation();
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold text-[#1C1C1E] dark:text-gray-100">{t('nav.services')}</h1>
      </div>
      <ServicesManager />
    </div>
  );
}