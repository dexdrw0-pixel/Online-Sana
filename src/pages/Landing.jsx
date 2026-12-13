import { useRef, useCallback, useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Link } from 'react-router-dom';
import { MessageCircle, Calendar, Check, Sparkles, Languages, CreditCard, BarChart3, Globe, ShieldCheck, Users, ArrowRight, Menu, X, Lock, Sun, Moon, ChevronDown, Mail, Monitor, Eye } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../context/ThemeContext';

function FadeIn({ children, delay = 0, direction = 'up', duration = 0.6, className = '' }) {
  const offsets = { up: { y: 30 }, down: { y: -30 }, left: { x: -30 }, right: { x: 30 } };
  const offset = offsets[direction] || { y: 30 };
  return (
    <motion.div
      initial={{ opacity: 0, ...offset }}
      whileInView={{ opacity: 1, y: 0, x: 0 }}
      viewport={{ once: true, margin: '-40px' }}
      transition={{ duration, ease: [0.25, 0.46, 0.45, 0.94], delay }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

function Magnet({ children, className = '', strength = 0.15 }) {
  const ref = useRef(null);
  const onMove = useCallback((e) => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const x = (e.clientX - r.left - r.width / 2) * strength;
    const y = (e.clientY - r.top - r.height / 2) * strength;
    el.style.transform = `translate(${x}px, ${y}px)`;
  }, [strength]);
  const onLeave = useCallback(() => {
    if (ref.current) ref.current.style.transform = 'translate(0, 0)';
  }, []);
  return <div ref={ref} onMouseMove={onMove} onMouseLeave={onLeave} className={className}>{children}</div>;
}

function AnimatedText({ text, className = '' }) {
  const chars = text.split('');
  return (
    <motion.p
      initial="hidden"
      whileInView="visible"
      viewport={{ once: true, margin: '-30px' }}
      transition={{ staggerChildren: 0.025 }}
      className={className}
    >
      {chars.map((c, i) => (
        <motion.span
          key={i}
          variants={{ hidden: { opacity: 0, y: 18 }, visible: { opacity: 1, y: 0, transition: { duration: 0.35, ease: [0.25, 0.46, 0.45, 0.94] } } }}
          className="inline-block"
        >{c === ' ' ? '\u00A0' : c}</motion.span>
      ))}
    </motion.p>
  );
}

function SanaLogo({ className = '' }) {
  return (
    <svg viewBox="0 0 200 200" className={className} aria-hidden="true">
      <circle cx="100" cy="100" r="5" fill="#6BD879" />
      <ellipse cx="100" cy="100" rx="55" ry="16" fill="none" stroke="#4CD964" strokeWidth="1.5" opacity="0.8" transform="rotate(0 100 100)" />
      <ellipse cx="100" cy="100" rx="55" ry="16" fill="none" stroke="#6BD879" strokeWidth="1.5" opacity="0.8" transform="rotate(60 100 100)" />
      <ellipse cx="100" cy="100" rx="55" ry="16" fill="none" stroke="#4CD964" strokeWidth="1.5" opacity="0.8" transform="rotate(120 100 100)" />
    </svg>
  );
}

const marqueeItems = [
  { labelKey: 'landing.marqueeItem1', icon: MessageCircle },
  { labelKey: 'landing.marqueeItem2', icon: MessageCircle },
  { labelKey: 'landing.marqueeItem3', icon: Languages },
  { labelKey: 'landing.marqueeItem4', icon: ShieldCheck },
  { labelKey: 'landing.marqueeItem5', icon: BarChart3 },
  { labelKey: 'landing.marqueeItem6', icon: CreditCard },
  { labelKey: 'landing.marqueeItem7', icon: Calendar },
  { labelKey: 'landing.marqueeItem8', icon: Globe },
  { labelKey: 'landing.marqueeItem9', icon: Users },
];

function OrbitLogo() {
  return (
    <svg viewBox="0 0 200 200" className="w-full h-full">
      <defs>
        <radialGradient id="glow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#4CD964" stopOpacity="0.3" />
          <stop offset="100%" stopColor="#4CD964" stopOpacity="0" />
        </radialGradient>
        <filter id="glowFilter">
          <feGaussianBlur stdDeviation="3" result="blur" />
          <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
      </defs>
      <circle cx="100" cy="100" r="80" fill="url(#glow)" />
      <circle cx="100" cy="100" r="6" fill="#6BD879" filter="url(#glowFilter)" />
      <ellipse cx="100" cy="100" rx="55" ry="18" fill="none" stroke="#4CD964" strokeWidth="1.5" opacity="0.7" transform="rotate(0 100 100)" />
      <ellipse cx="100" cy="100" rx="55" ry="18" fill="none" stroke="#6BD879" strokeWidth="1.5" opacity="0.7" transform="rotate(60 100 100)" />
      <ellipse cx="100" cy="100" rx="55" ry="18" fill="none" stroke="#4CD964" strokeWidth="1.5" opacity="0.7" transform="rotate(120 100 100)" />
      {[0, 60, 120].map((angle, i) => (
        <circle key={i} cx={100 + 55 * Math.cos((angle - 90) * Math.PI / 180)} cy={100 + 18 * Math.sin((angle - 90) * Math.PI / 180)} r="3" fill="#6BD879" opacity="0.9" />
      ))}
    </svg>
  );
}

function Navbar({ menuOpen, setMenuOpen, activeSection }) {
  const { t, i18n } = useTranslation();
  const { isDark, toggle: toggleTheme } = useTheme();
  const [langOpen, setLangOpen] = useState(false);
  const navItems = [
    { labelKey: 'landing.nav.features', sectionId: 'features' },
    { labelKey: 'landing.nav.howItWorks', sectionId: 'how-it-works' },
    { labelKey: 'landing.nav.contact', sectionId: 'contact' },
  ];
  const altBg = isDark ? 'bg-[#0F1B2E]/80' : 'bg-white/80';

  return (
    <nav className={`fixed top-0 left-0 right-0 z-50 ${altBg} backdrop-blur-md border-b dark:border-white/5 border-gray-200/60`}>
      <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between">
        <a href="#hero" className="flex items-center gap-2 cursor-pointer">
          <SanaLogo className="w-6 h-6" />
          <span className="text-xl font-bold tracking-tight text-[#1C1C1E] dark:text-white">SANA</span>
        </a>
        <div className="hidden md:flex items-center gap-5 lg:gap-6">
          {navItems.map(item => (
            <a key={item.sectionId} href={`#${item.sectionId}`} className={`text-xs uppercase tracking-[0.15em] transition-colors cursor-pointer ${activeSection === item.sectionId ? 'text-[#6BD879]' : 'text-gray-500 dark:text-white/60 hover:text-[#1C1C1E] dark:hover:text-white'}`}>{t(item.labelKey)}</a>
          ))}
          <button onClick={toggleTheme} className="p-1.5 rounded-lg text-gray-500 dark:text-white/60 hover:text-[#1C1C1E] dark:hover:text-white transition-colors cursor-pointer" aria-label={isDark ? t('common.lightMode') : t('common.darkMode')}>
            {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
          <div className="relative">
            <button onClick={() => setLangOpen(o => !o)} className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-white/60 hover:text-[#1C1C1E] dark:hover:text-white hover:bg-gray-100 dark:hover:bg-white/5 transition-colors cursor-pointer">
              <Globe className="w-3.5 h-3.5" />
              <span>{i18n.language.toUpperCase()}</span>
              <ChevronDown className={`w-3 h-3 transition-transform ${langOpen ? 'rotate-180' : ''}`} />
            </button>
            <AnimatePresence>
              {langOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setLangOpen(false)} />
                  <motion.div
                    initial={{ opacity: 0, scale: 0.95, y: -4 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.95, y: -4 }}
                    transition={{ duration: 0.15 }}
                    className="absolute right-0 mt-2 w-28 rounded-xl bg-white dark:bg-[#1C1C1E] border border-gray-100 dark:border-white/10 shadow-lg z-50 overflow-hidden"
                  >
                    {['en', 'fr', 'ar'].map(l => (
                      <button key={l} onClick={() => { i18n.changeLanguage(l); setLangOpen(false); }}
                        className={`flex items-center justify-between w-full px-4 py-2.5 text-xs font-semibold uppercase tracking-wider transition-colors cursor-pointer ${i18n.language === l ? 'text-[#4CD964] dark:text-[#6BD879] bg-[#4CD964]/5 dark:bg-[#6BD879]/10' : 'text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-white/5'}`}>
                        <span>{l.toUpperCase()}</span>
                        {i18n.language === l && <Check className="w-3 h-3 text-[#4CD964] dark:text-[#6BD879]" />}
                      </button>
                    ))}
                  </motion.div>
                </>
              )}
            </AnimatePresence>
          </div>
          <Link to="/login" className="text-xs uppercase tracking-[0.15em] text-gray-500 dark:text-white/50 hover:text-[#1C1C1E] dark:hover:text-white transition-colors cursor-pointer ml-2">{t('landing.nav.logIn')}</Link>
          <a href="#contact" className="px-3.5 py-1.5 rounded-full text-[11px] font-semibold tracking-wider uppercase border dark:border-white/20 border-gray-200 text-gray-500 dark:text-white/80 hover:border-[#6BD879] hover:text-[#6BD879] transition-colors cursor-pointer">{t('landing.nav.requestDemo')}</a>
          <Link to="/signup">
            <motion.button whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.97 }}
              className="px-4 py-1.5 rounded-full text-[11px] font-semibold tracking-wider uppercase cursor-pointer"
              style={{
                background: 'linear-gradient(123deg, #4CD964, #1C1C1E)',
                boxShadow: '0 0 0 1px rgba(15,139,139,0.3), 0 4px 20px rgba(15,139,139,0.2)',
              }}>
              {t('landing.nav.getStarted')}
            </motion.button>
          </Link>
        </div>
        <button onClick={() => setMenuOpen(o => !o)} className="md:hidden text-gray-500 dark:text-white/80 p-1 cursor-pointer">
          {menuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
        </button>
      </div>
      {menuOpen && (
        <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} className="md:hidden bg-white dark:bg-[#0F1B2E] border-t dark:border-white/5 border-gray-200/60 px-6 py-4 space-y-3">
          {navItems.map(item => (
            <a key={item.sectionId} href={`#${item.sectionId}`} onClick={() => setMenuOpen(false)} className="block text-sm text-gray-500 dark:text-white/70 hover:text-[#1C1C1E] dark:hover:text-white transition-colors cursor-pointer">{t(item.labelKey)}</a>
          ))}
          <div className="flex items-center justify-between pt-1 pb-2 border-b dark:border-white/5 border-gray-100">
            <div className="relative">
              <button onClick={() => setLangOpen(o => !o)} className="flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-white/60 hover:text-[#1C1C1E] dark:hover:text-white hover:bg-gray-100 dark:hover:bg-white/5 transition-colors cursor-pointer">
                <Globe className="w-3.5 h-3.5" />
                <span>{i18n.language.toUpperCase()}</span>
                <ChevronDown className={`w-3 h-3 transition-transform ${langOpen ? 'rotate-180' : ''}`} />
              </button>
              <AnimatePresence>
                {langOpen && (
                  <>
                    <div className="fixed inset-0 z-40" onClick={() => setLangOpen(false)} />
                    <motion.div
                      initial={{ opacity: 0, scale: 0.95, y: -4 }}
                      animate={{ opacity: 1, scale: 1, y: 0 }}
                      exit={{ opacity: 0, scale: 0.95, y: -4 }}
                      transition={{ duration: 0.15 }}
                      className="absolute left-0 mt-2 w-28 rounded-xl bg-white dark:bg-[#1C1C1E] border border-gray-100 dark:border-white/10 shadow-lg z-50 overflow-hidden"
                    >
                      {['en', 'fr', 'ar'].map(l => (
                        <button key={l} onClick={() => { i18n.changeLanguage(l); setLangOpen(false); }}
                          className={`flex items-center justify-between w-full px-4 py-2.5 text-xs font-semibold uppercase tracking-wider transition-colors cursor-pointer ${i18n.language === l ? 'text-[#4CD964] dark:text-[#6BD879] bg-[#4CD964]/5 dark:bg-[#6BD879]/10' : 'text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-white/5'}`}>
                          <span>{l.toUpperCase()}</span>
                          {i18n.language === l && <Check className="w-3 h-3 text-[#4CD964] dark:text-[#6BD879]" />}
                        </button>
                      ))}
                    </motion.div>
                  </>
                )}
              </AnimatePresence>
            </div>
            <button onClick={toggleTheme} className="p-1 text-gray-500 dark:text-white/60 hover:text-[#1C1C1E] dark:hover:text-white cursor-pointer">
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
          <Link to="/login" onClick={() => setMenuOpen(false)} className="block text-sm text-gray-500 dark:text-white/50 hover:text-[#1C1C1E] dark:hover:text-white transition-colors">{t('landing.nav.logIn')}</Link>
          <div className="flex flex-col gap-2 pt-2">
            <a href="#contact" onClick={() => setMenuOpen(false)} className="block text-center px-4 py-2 rounded-full text-xs font-semibold tracking-wider uppercase border dark:border-white/20 border-gray-200 text-gray-500 dark:text-white/80 hover:border-[#6BD879] hover:text-[#6BD879] transition-colors cursor-pointer">{t('landing.nav.requestDemo')}</a>
            <Link to="/signup" onClick={() => setMenuOpen(false)} className="block text-center px-4 py-2 rounded-full text-xs font-semibold tracking-wider uppercase cursor-pointer" style={{ background: 'linear-gradient(123deg, #4CD964, #1C1C1E)', boxShadow: '0 0 0 1px rgba(15,139,139,0.3)' }}>{t('landing.nav.getStarted')}</Link>
          </div>
        </motion.div>
      )}
    </nav>
  );
}

export default function Landing() {
  const { t, i18n } = useTranslation();
  const { isDark } = useTheme();
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeSection, setActiveSection] = useState('hero');
  const [screenshotLightbox, setScreenshotLightbox] = useState(null);

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach(entry => {
          if (entry.isIntersecting) setActiveSection(entry.target.id);
        });
      },
      { rootMargin: '-80px 0px -50% 0px' }
    );
    const els = document.querySelectorAll('section[id], footer[id]');
    els.forEach(el => observer.observe(el));
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') setScreenshotLightbox(null); };
    if (screenshotLightbox !== null) window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [screenshotLightbox]);

  return (
    <div className={`${isDark ? 'bg-[#0F1B2E] text-white' : 'bg-white text-[#1C1C1E]'} overflow-x-hidden font-['Kanit',sans-serif]`}>
      <Navbar menuOpen={menuOpen} setMenuOpen={setMenuOpen} activeSection={activeSection} />

      {/* HERO */}
      <section id="hero" className="min-h-screen flex flex-col relative overflow-hidden pt-16 scroll-mt-20">
        <div className="absolute inset-0 pointer-events-none" style={{ willChange: 'transform' }}>
          <motion.div
            className="absolute top-1/4 left-1/4 w-[500px] h-[500px] rounded-full"
            style={{ background: isDark ? 'rgba(15,139,139,0.1)' : 'rgba(15,139,139,0.06)', filter: 'blur(120px)', willChange: 'transform' }}
            animate={{ x: [0, 30, -20, 0], y: [0, -20, 30, 0] }}
            transition={{ duration: 25, repeat: Infinity, ease: 'easeInOut' }}
          />
          <motion.div
            className="absolute top-1/3 right-1/4 w-[400px] h-[400px] rounded-full"
            style={{ background: isDark ? 'rgba(79,209,197,0.08)' : 'rgba(79,209,197,0.04)', filter: 'blur(100px)', willChange: 'transform' }}
            animate={{ x: [0, -25, 20, 0], y: [0, 25, -15, 0] }}
            transition={{ duration: 30, repeat: Infinity, ease: 'easeInOut' }}
          />
        </div>
        <div className={`absolute inset-0 ${isDark ? 'bg-[radial-gradient(ellipse_at_center,rgba(15,139,139,0.08)_0%,transparent_70%)]' : 'bg-[radial-gradient(ellipse_at_center,rgba(15,139,139,0.03)_0%,transparent_70%)]'}`} />
        <div className="flex-1 flex items-center w-full relative z-10">
          <div className="max-w-7xl mx-auto px-6 w-full">
            <div className="grid lg:grid-cols-2 gap-12 items-center">
              <div className="relative z-10">
                <FadeIn delay={0.05}>
                  <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#6BD879]/10 border border-[#6BD879]/20 text-[#6BD879] text-xs font-medium tracking-wider uppercase mb-6">
                    <Sparkles className="w-3 h-3" />
                    {t('landing.hero.badge')}
                  </div>
                </FadeIn>
                <FadeIn delay={0.1}>
                  <h1 className="text-[clamp(3.5rem,12vw,8rem)] font-black leading-[0.85] tracking-tight flex items-center gap-3">
                    <SanaLogo className="w-[clamp(2.5rem,8vw,6rem)] h-[clamp(2.5rem,8vw,6rem)]" />
                    <span className="bg-gradient-to-r from-[#4CD964] to-[#6BD879] bg-clip-text text-transparent">SANA</span>
                  </h1>
                </FadeIn>
                <FadeIn delay={0.2}>
                  <div className="mt-4 md:mt-5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm md:text-base text-[#6BD879] font-medium tracking-[0.12em] uppercase">
                    <span>{t('landing.hero.kickerReceptionist')}</span>
                    <span className={`select-none ${isDark ? 'text-white/20' : 'text-gray-300'}`}>•</span>
                    <span>{t('landing.hero.kickerLanguages')}</span>
                    <span className={`select-none ${isDark ? 'text-white/20' : 'text-gray-300'}`}>•</span>
                    <span>{t('landing.hero.kickerAvailability')}</span>
                  </div>
                </FadeIn>
                <FadeIn delay={0.35}>
                  <p className={`mt-5 md:mt-6 text-lg md:text-xl max-w-md leading-relaxed ${isDark ? 'text-white/60' : 'text-gray-500'}`}>
                    {t('landing.hero.subtitle')}
                  </p>
                </FadeIn>
                <FadeIn delay={0.5}>
                  <div className="mt-8 flex flex-wrap items-center gap-4">
                    <Link to="/signup">
                      <motion.button whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.97 }}
                        className="px-8 py-3.5 rounded-full text-sm font-semibold tracking-wider uppercase cursor-pointer"
                        style={{
                          background: 'linear-gradient(123deg, #4CD964, #1C1C1E)',
                          boxShadow: '0 0 0 1px rgba(15,139,139,0.3), 0 4px 20px rgba(15,139,139,0.2)',
                        }}>
                        {t('landing.hero.getStarted')}
                      </motion.button>
                    </Link>
                    <a href="#contact">
                      <motion.button whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.97 }}
                        className={`px-8 py-3.5 rounded-full text-sm font-semibold tracking-wider uppercase border transition-colors cursor-pointer ${isDark ? 'border-white/20 text-white/70 hover:border-[#6BD879] hover:text-[#6BD879]' : 'border-gray-300 text-gray-500 hover:border-[#4CD964] hover:text-[#4CD964]'}`}>
                        {t('landing.hero.requestDemo')}
                      </motion.button>
                    </a>
                  </div>
                </FadeIn>
              </div>
              <FadeIn delay={0.3} direction="right" className="flex justify-center lg:justify-end">
                <div className="relative">
                  <Magnet strength={0.08} className="w-80 h-80 md:w-96 md:h-96 xl:w-[480px] xl:h-[480px]">
                    <OrbitLogo />
                  </Magnet>
                  <motion.div className="absolute top-8 left-2 w-2 h-2 rounded-full bg-[#6BD879]/40" style={{ willChange: 'transform' }} animate={{ y: [0, -15, 0], opacity: [0.3, 0.7, 0.3] }} transition={{ duration: 4, repeat: Infinity, ease: 'easeInOut', delay: 0.5 }} />
                  <motion.div className="absolute top-12 right-2 w-1.5 h-1.5 rounded-full bg-[#4CD964]/30" style={{ willChange: 'transform' }} animate={{ y: [0, 12, 0], opacity: [0.2, 0.6, 0.2] }} transition={{ duration: 5, repeat: Infinity, ease: 'easeInOut', delay: 1.5 }} />
                  <motion.div className="absolute bottom-16 left-6 w-2.5 h-2.5 rounded-full bg-[#6BD879]/30" style={{ willChange: 'transform' }} animate={{ y: [0, -10, 0], opacity: [0.2, 0.5, 0.2] }} transition={{ duration: 3.5, repeat: Infinity, ease: 'easeInOut', delay: 2.5 }} />
                  <motion.div className="absolute bottom-24 right-4 w-1.5 h-1.5 rounded-full bg-[#4CD964]/40" style={{ willChange: 'transform' }} animate={{ y: [0, 8, 0], opacity: [0.4, 0.8, 0.4] }} transition={{ duration: 4.5, repeat: Infinity, ease: 'easeInOut', delay: 0.8 }} />
                  <motion.div className="absolute top-1/2 -left-4 w-1 h-1 rounded-full bg-[#6BD879]/50" style={{ willChange: 'transform' }} animate={{ y: [0, -18, 0], opacity: [0.5, 0.9, 0.5] }} transition={{ duration: 6, repeat: Infinity, ease: 'easeInOut', delay: 1.8 }} />
                </div>
              </FadeIn>
            </div>
          </div>
        </div>
        <FadeIn delay={0.6}>
          <div className="relative z-10 w-full pb-4">
            <div className="max-w-7xl mx-auto px-6">
              <div className="flex items-center justify-center gap-8 md:gap-16 text-center">
                <div><span className="text-2xl font-bold text-[#6BD879]">3</span><span className={`block text-xs tracking-wider uppercase mt-1 ${isDark ? 'text-white/40' : 'text-gray-500'}`}>{t('landing.hero.statLanguages')}</span></div>
                <div className={`w-px h-10 ${isDark ? 'bg-white/10' : 'bg-gray-200'}`} />
                <div><span className="text-2xl font-bold text-[#6BD879]">24/7</span><span className={`block text-xs tracking-wider uppercase mt-1 ${isDark ? 'text-white/40' : 'text-gray-500'}`}>{t('landing.hero.statAvailability')}</span></div>
                <div className={`w-px h-10 ${isDark ? 'bg-white/10' : 'bg-gray-200'}`} />
                <div><span className="text-2xl font-bold text-[#6BD879]">0</span><span className={`block text-xs tracking-wider uppercase mt-1 ${isDark ? 'text-white/40' : 'text-gray-500'}`}>{t('landing.hero.statDoubleBooking')}</span></div>
              </div>
            </div>
          </div>
        </FadeIn>
        <FadeIn delay={0.8}>
          <div className="relative z-10 pb-8">
            <motion.div className={`flex flex-col items-center gap-1 ${isDark ? 'text-white/30' : 'text-gray-400'}`} animate={{ y: [0, 8, 0] }} transition={{ duration: 2, repeat: Infinity, ease: 'easeInOut' }}>
              <span className="text-[10px] tracking-[0.2em] uppercase">{t('landing.scroll')}</span>
              <ArrowRight className="w-4 h-4 -rotate-90" />
            </motion.div>
          </div>
        </FadeIn>
      </section>

      {/* MARQUEE */}
      <section className="py-16 overflow-hidden">
        <FadeIn>
          <div className="flex overflow-hidden mb-6">
            <div className="flex gap-4 animate-marquee shrink-0 pr-4">
              {[...marqueeItems, ...marqueeItems].map((item, i) => (
                <div key={i} className={`flex items-center gap-2.5 px-5 py-2.5 rounded-full border text-sm whitespace-nowrap shrink-0 ${isDark ? 'bg-white/5 border-white/10 text-white/70' : 'bg-gray-50 border-gray-100 text-gray-500'}`}>
                  <item.icon className="w-4 h-4 text-[#6BD879]" />
                  {t(item.labelKey)}
                </div>
              ))}
            </div>
          </div>
          <div className="flex overflow-hidden">
            <div className="flex gap-4 animate-marquee-reverse shrink-0 pr-4">
              {[...marqueeItems, ...marqueeItems].reverse().map((item, i) => (
                <div key={i} className={`flex items-center gap-2.5 px-5 py-2.5 rounded-full border text-sm whitespace-nowrap shrink-0 ${isDark ? 'bg-white/5 border-white/10 text-white/70' : 'bg-gray-50 border-gray-100 text-gray-500'}`}>
                  <item.icon className="w-4 h-4 text-[#4CD964]" />
                  {t(item.labelKey)}
                </div>
              ))}
            </div>
          </div>
        </FadeIn>
      </section>

      {/* PAIN POINTS — Why Sana? */}
      <section className="py-24 relative overflow-hidden scroll-mt-20">
        <div className="max-w-6xl mx-auto px-6">
          <FadeIn>
            <h2 className="text-4xl md:text-5xl font-bold bg-gradient-to-r from-[#4CD964] to-[#6BD879] bg-clip-text text-transparent text-center">{t('landing.painTitle')}</h2>
          </FadeIn>
          <div className="mt-16 grid md:grid-cols-3 gap-6">
            {[
              { icon: MessageCircle, titleKey: 'landing.pain1Title', descKey: 'landing.pain1Desc' },
              { icon: Calendar, titleKey: 'landing.pain2Title', descKey: 'landing.pain2Desc' },
              { icon: BarChart3, titleKey: 'landing.pain3Title', descKey: 'landing.pain3Desc' },
            ].map((item, i) => (
              <FadeIn key={item.titleKey} delay={i * 0.1}>
                <div className={`rounded-2xl p-8 border h-full ${isDark ? 'bg-[#1C1C1E]/50 border-white/5' : 'bg-gray-50 border-gray-100'}`}>
                  <div className="w-10 h-10 rounded-lg bg-[#4CD964]/20 flex items-center justify-center mb-5">
                    <item.icon className="w-5 h-5 text-[#6BD879]" />
                  </div>
                  <h3 className={`text-lg font-semibold mb-3 ${isDark ? 'text-white' : 'text-[#1C1C1E]'}`}>{t(item.titleKey)}</h3>
                  <p className={`text-sm leading-relaxed ${isDark ? 'text-white/50' : 'text-gray-500'}`}>{t(item.descKey)}</p>
                </div>
              </FadeIn>
            ))}
          </div>
        </div>
      </section>

      {/* CORE FEATURES */}
      <section id="features" className="bg-white dark:bg-white text-[#1C1C1E] rounded-t-[2.5rem] py-24 scroll-mt-20">
        <div className="max-w-6xl mx-auto px-6">
          <FadeIn>
            <h2 className="text-4xl md:text-5xl font-bold text-[#1C1C1E] text-center">{t('landing.featuresTitle')}</h2>
          </FadeIn>
          <div className="mt-20 space-y-24">
            <FadeIn>
              <div className="grid md:grid-cols-2 gap-12 items-center">
                <div>
                  <span className="text-sm text-[#4CD964] font-semibold tracking-wider uppercase">{t('landing.featuresReceptionistBadge')}</span>
                  <h3 className="mt-3 text-2xl font-bold">{t('landing.featuresReceptionistTitle')}</h3>
                  <p className="mt-4 text-gray-500 leading-relaxed">{t('landing.featuresReceptionistDesc')}</p>
                </div>
                <div className="bg-gray-50 rounded-2xl p-8 border border-gray-100">
                  <div className="bg-white rounded-xl border border-gray-100 p-4 shadow-sm">
                    <div className="flex items-center justify-between mb-3">
                      <span className="text-[10px] uppercase tracking-wider text-gray-400">New booking request</span>
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#4CD964]/10 text-[#3aa94e] font-medium">Instagram</span>
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="w-9 h-9 rounded-full bg-[#4CD964]/15 text-[#3aa94e] flex items-center justify-center text-xs font-semibold">SB</div>
                      <div>
                        <p className="text-sm font-medium text-gray-700">Sarah Benali</p>
                        <p className="text-xs text-gray-500">Tomorrow · 10:00</p>
                      </div>
                    </div>
                    <div className="mt-4 flex gap-2">
                      <span className="flex-1 text-center text-xs font-semibold text-white bg-[#4CD964] rounded-lg py-2">Confirm</span>
                      <span className="flex-1 text-center text-xs font-semibold text-gray-600 bg-gray-100 rounded-lg py-2">Reschedule</span>
                    </div>
                  </div>
                  <div className="mt-3 flex items-center justify-between rounded-xl border border-gray-100 bg-white px-4 py-3 text-xs text-gray-500">
                    <span>2 more requests waiting</span>
                    <span className="text-[#3aa94e] font-semibold">View all</span>
                  </div>
                </div>
              </div>
            </FadeIn>
            <FadeIn>
              <div className="grid md:grid-cols-2 gap-12 items-center">
                <div className="order-last md:order-first">
                  <div className="bg-gray-50 rounded-2xl p-8 border border-gray-100">
                    <div className="grid grid-cols-7 gap-1 text-center">
                      {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map(d => <span key={d} className="text-[10px] text-gray-400 font-medium uppercase tracking-wider py-1">{d}</span>)}
                      {Array.from({ length: 31 }, (_, i) => (
                        <div key={i} className={`text-xs py-2 rounded-md ${i + 1 === 15 ? 'bg-[#4CD964] text-white font-semibold' : i + 1 === 18 ? 'bg-[#4CD964]/10 text-[#4CD964]' : 'text-gray-500 hover:bg-gray-100'}`}>{i + 1}</div>
                      ))}
                    </div>
                  </div>
                </div>
                <div>
                  <span className="text-sm text-[#4CD964] font-semibold tracking-wider uppercase">{t('landing.featuresCalendarBadge')}</span>
                  <h3 className="mt-3 text-2xl font-bold">{t('landing.featuresCalendarTitle')}</h3>
                  <p className="mt-4 text-gray-500 leading-relaxed">{t('landing.featuresCalendarDesc')}</p>
                </div>
              </div>
            </FadeIn>
            <FadeIn>
              <div className="grid md:grid-cols-2 gap-12 items-center">
                <div>
                  <span className="text-sm text-[#4CD964] font-semibold tracking-wider uppercase">{t('landing.featuresAnalyticsBadge')}</span>
                  <h3 className="mt-3 text-2xl font-bold">{t('landing.featuresAnalyticsTitle')}</h3>
                  <p className="mt-4 text-gray-500 leading-relaxed">{t('landing.featuresAnalyticsDesc')}</p>
                </div>
                <div className="bg-gray-50 rounded-2xl p-8 border border-gray-100">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="bg-white rounded-xl p-4 border border-gray-100 shadow-sm"><span className="text-xs text-gray-400">Appointments</span><p className="text-2xl font-bold text-[#1C1C1E] mt-1">142</p><span className="text-[10px] text-green-500">+12% vs last month</span></div>
                    <div className="bg-white rounded-xl p-4 border border-gray-100 shadow-sm"><span className="text-xs text-gray-400">Revenue</span><p className="text-2xl font-bold text-[#1C1C1E] mt-1">426k DA</p><span className="text-[10px] text-green-500">+8% vs last month</span></div>
                    <div className="bg-white rounded-xl p-4 border border-gray-100 shadow-sm"><span className="text-xs text-gray-400">New Patients</span><p className="text-2xl font-bold text-[#1C1C1E] mt-1">28</p><span className="text-[10px] text-green-500">+5% vs last month</span></div>
                    <div className="bg-white rounded-xl p-4 border border-gray-100 shadow-sm"><span className="text-xs text-gray-400">Cancel Rate</span><p className="text-2xl font-bold text-[#1C1C1E] mt-1">6%</p><span className="text-[10px] text-red-400">+2% vs last month</span></div>
                  </div>
                </div>
              </div>
            </FadeIn>
          </div>
        </div>
      </section>

      {/* SEE SANA IN ACTION */}
      <section className={`py-24 ${isDark ? 'bg-[#0F1B2E]' : 'bg-gray-50'}`}>
        <div className="max-w-6xl mx-auto px-6">
          <FadeIn>
            <div className="text-center mb-16">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#6BD879]/10 border border-[#6BD879]/20 text-[#6BD879] text-xs font-medium tracking-wider uppercase mb-4">
                <Eye className="w-3 h-3" />
                {t('landing.showcaseBadge')}
              </div>
              <h2 className={`text-4xl md:text-5xl font-bold ${isDark ? 'text-white' : 'text-[#1C1C1E]'}`}>{t('landing.showcaseTitle')}</h2>
            </div>
          </FadeIn>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-8">
            {[
              { src: '/screenshots/Dashboard card.png', labelKey: 'landing.showcaseDashboardBadge', descKey: 'landing.showcaseDashboardDesc' },
              { src: '/screenshots/Calendar card.png', labelKey: 'landing.showcaseCalendarBadge', descKey: 'landing.showcaseCalendarDesc' },
              { src: '/screenshots/Patients card.png', labelKey: 'landing.showcasePatientsBadge', descKey: 'landing.showcasePatientsDesc' },
              { src: '/screenshots/Analytics card.png', labelKey: 'landing.showcaseAnalyticsBadge', descKey: 'landing.showcaseAnalyticsDesc' },
            ].map((shot, i) => (
              <FadeIn key={shot.labelKey} delay={i * 0.1}>
                <motion.button
                  whileHover={{ scale: 1.02, y: -4 }}
                  whileTap={{ scale: 0.98 }}
                  onClick={() => setScreenshotLightbox(shot)}
                  className={`group relative w-full rounded-2xl overflow-hidden border cursor-pointer transition-shadow duration-300 ${
                    isDark
                      ? 'bg-[#1C1C1E]/50 border-white/5 hover:shadow-[0_8px_40px_rgba(15,139,139,0.15)]'
                      : 'bg-white border-gray-100 hover:shadow-[0_8px_40px_rgba(15,139,139,0.1)]'
                  }`}
                >
                  <div className="aspect-video w-full overflow-hidden">
                    <img
                      src={shot.src}
                      alt={t(shot.labelKey)}
                      className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                      loading="lazy"
                    />
                  </div>
                  <div className={`px-5 py-5 text-center ${isDark ? 'bg-[#1C1C1E]/80' : 'bg-white'}`}>
                    <h3 className={`text-base font-bold mb-1.5 ${isDark ? 'text-white' : 'text-[#1C1C1E]'}`}>{t(shot.labelKey)}</h3>
                    <p className={`text-sm leading-relaxed ${isDark ? 'text-white/50' : 'text-gray-500'}`}>{t(shot.descKey)}</p>
                  </div>
                </motion.button>
              </FadeIn>
            ))}
          </div>
        </div>
      </section>

      {/* DATA SECURITY */}
      <section className={`py-24 ${isDark ? 'bg-[#0F1B2E]' : 'bg-gray-50'}`}>
        <div className="max-w-4xl mx-auto px-6">
          <FadeIn>
            <div className={`rounded-3xl border p-10 md:p-14 text-center ${isDark ? 'bg-[#1C1C1E]/80 border-white/5' : 'bg-white border-gray-100'}`}>
              <div className="w-12 h-12 rounded-xl bg-[#4CD964]/20 flex items-center justify-center mx-auto mb-6">
                <Lock className="w-6 h-6 text-[#6BD879]" />
              </div>
              <h2 className={`text-2xl md:text-3xl font-bold ${isDark ? 'text-white' : 'text-[#1C1C1E]'}`}>{t('landing.securityTitle')}</h2>
              <p className={`mt-4 leading-relaxed max-w-2xl mx-auto ${isDark ? 'text-white/50' : 'text-gray-500'}`}>{t('landing.securityDesc')}</p>
            </div>
          </FadeIn>
        </div>
      </section>

      {/* HOW IT WORKS */}
      <section id="how-it-works" className="bg-white dark:bg-white text-[#1C1C1E] py-24 scroll-mt-20">
        <div className="max-w-6xl mx-auto px-6">
          <FadeIn>
            <h2 className="text-4xl md:text-5xl font-bold text-[#1C1C1E] text-center">{t('landing.howTitle')}</h2>
          </FadeIn>
          <div className="mt-16 grid md:grid-cols-3 gap-8 relative">
            <div className="hidden md:block absolute top-5 left-[16.66%] right-[16.66%] h-px bg-gray-200" />
            {[
              { num: '01', titleKey: 'landing.howStep1Title', descKey: 'landing.howStep1Desc', badge: null },
              { num: '02', titleKey: 'landing.howStep2Title', descKey: 'landing.howStep2Desc', badge: 'Premium' },
              { num: '03', titleKey: 'landing.howStep3Title', descKey: 'landing.howStep3Desc', badge: null },
            ].map((step, i) => (
              <FadeIn key={step.titleKey} delay={i * 0.1}>
                <div className="text-center relative">
                  <div className="w-10 h-10 rounded-full bg-[#4CD964] text-white flex items-center justify-center mx-auto text-lg font-bold relative z-10">{step.num}</div>
                  <h3 className="mt-6 text-lg font-semibold">{t(step.titleKey)}</h3>
                  <p className="mt-3 text-sm text-gray-500 leading-relaxed max-w-xs mx-auto">{t(step.descKey)}</p>
                  {step.badge && <span className="inline-block mt-3 px-2.5 py-0.5 rounded-full bg-[#4CD964]/10 text-[#4CD964] text-[10px] font-semibold tracking-wider uppercase">{t('landing.howBadge')}</span>}
                </div>
              </FadeIn>
            ))}
          </div>
        </div>
      </section>

      {/* CONTACT US */}
      <section id="contact" className={`py-24 scroll-mt-20 ${isDark ? 'bg-[#0F1B2E]' : 'bg-gray-50'}`}>
        <div className="max-w-4xl mx-auto px-6">
          <FadeIn>
            <div className="text-center mb-14">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#6BD879]/10 border border-[#6BD879]/20 text-[#6BD879] text-xs font-medium tracking-wider uppercase mb-4">
                <MessageCircle className="w-3 h-3" />
                {t('landing.contactBadge')}
              </div>
              <h2 className={`text-4xl md:text-5xl font-bold ${isDark ? 'text-white' : 'text-[#1C1C1E]'}`}>{t('landing.contactTitle')}</h2>
            </div>
          </FadeIn>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 mb-14">
            <FadeIn delay={0.1}>
              <a
                href="https://wa.me/213667220994"
                target="_blank"
                rel="noopener noreferrer"
                className={`group block rounded-2xl p-8 border transition-shadow duration-300 ${
                  isDark
                    ? 'bg-[#1C1C1E]/50 border-white/5 hover:shadow-[0_8px_40px_rgba(37,211,102,0.1)]'
                    : 'bg-white border-gray-100 hover:shadow-[0_8px_40px_rgba(37,211,102,0.08)]'
                }`}
              >
                <div className="w-12 h-12 rounded-xl bg-[#25D366]/15 flex items-center justify-center mb-5">
                  <MessageCircle className="w-6 h-6 text-[#25D366]" />
                </div>
                <h3 className={`text-lg font-semibold mb-2 ${isDark ? 'text-white' : 'text-[#1C1C1E]'}`}>{t('landing.contactWhatsAppTitle')}</h3>
                <p className={`text-sm leading-relaxed mb-4 ${isDark ? 'text-white/50' : 'text-gray-500'}`}>{t('landing.contactWhatsAppDesc')}</p>
                <span className={`inline-flex items-center gap-1.5 text-sm font-semibold ${isDark ? 'text-[#25D366]' : 'text-[#25D366]'}`}>
                  +213 667 220 994
                  <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-1" />
                </span>
              </a>
            </FadeIn>
            <FadeIn delay={0.2}>
              <a
                href="mailto:sanasupport1@gmail.com"
                className={`group block rounded-2xl p-8 border transition-shadow duration-300 ${
                  isDark
                    ? 'bg-[#1C1C1E]/50 border-white/5 hover:shadow-[0_8px_40px_rgba(15,139,139,0.15)]'
                    : 'bg-white border-gray-100 hover:shadow-[0_8px_40px_rgba(15,139,139,0.1)]'
                }`}
              >
                <div className="w-12 h-12 rounded-xl bg-[#4CD964]/15 flex items-center justify-center mb-5">
                  <Mail className="w-6 h-6 text-[#6BD879]" />
                </div>
                <h3 className={`text-lg font-semibold mb-2 ${isDark ? 'text-white' : 'text-[#1C1C1E]'}`}>{t('landing.contactEmailTitle')}</h3>
                <p className={`text-sm leading-relaxed mb-4 ${isDark ? 'text-white/50' : 'text-gray-500'}`}>{t('landing.contactEmailDesc')}</p>
                <span className={`inline-flex items-center gap-1.5 text-sm font-semibold ${isDark ? 'text-[#6BD879]' : 'text-[#4CD964]'}`}>
                  sanasupport1@gmail.com
                  <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-1" />
                </span>
              </a>
            </FadeIn>
          </div>
          <FadeIn delay={0.3}>
            <div className={`text-center rounded-2xl p-8 border ${isDark ? 'bg-[#1C1C1E]/30 border-white/5' : 'bg-white border-gray-100'}`}>
              <p className={`text-lg font-medium ${isDark ? 'text-white/70' : 'text-gray-600'}`}>{t('landing.contactCtaMessage')}</p>
            </div>
          </FadeIn>
        </div>
      </section>

      {/* FINAL CTA */}
      <section className="py-24 relative overflow-hidden" style={{ background: isDark ? 'linear-gradient(135deg, #0F1B2E 0%, rgba(15,139,139,0.12) 50%, #0F1B2E 100%)' : 'linear-gradient(135deg, #f8fafc 0%, rgba(15,139,139,0.06) 50%, #f8fafc 100%)' }}>
        <div className="max-w-3xl mx-auto px-6 text-center relative z-10">
          <FadeIn>
            <h2 className={`text-3xl md:text-4xl font-bold leading-tight ${isDark ? 'text-white' : 'text-[#1C1C1E]'}`}>{t('landing.ctaTitle')}</h2>
          </FadeIn>
          <FadeIn delay={0.15}>
            <p className={`mt-4 text-lg ${isDark ? 'text-white/50' : 'text-gray-500'}`}>{t('landing.ctaSubtitle')}</p>
          </FadeIn>
          <FadeIn delay={0.3}>
            <Link to="/signup">
              <motion.button whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.97 }}
                className="mt-8 px-10 py-4 rounded-full text-sm font-semibold tracking-wider uppercase cursor-pointer inline-flex items-center gap-2"
                style={{
                  background: 'linear-gradient(123deg, #4CD964, #1C1C1E)',
                  boxShadow: '0 0 0 1px rgba(15,139,139,0.3), 0 4px 30px rgba(15,139,139,0.3)',
                }}>
                {t('landing.ctaButton')} <ArrowRight className="w-4 h-4" />
              </motion.button>
            </Link>
          </FadeIn>
        </div>
      </section>

      {/* FOOTER */}
      <footer className={`border-t py-12 ${isDark ? 'bg-[#0F1B2E] border-white/5' : 'bg-white border-gray-200'}`}>
        <div className="max-w-6xl mx-auto px-6">
          <div className="flex flex-col md:flex-row items-center justify-between gap-6">
            <div className="flex items-center gap-2">
              <SanaLogo className="w-5 h-5" />
              <span className={`text-lg font-bold tracking-tight ${isDark ? 'text-white' : 'text-[#1C1C1E]'}`}>SANA</span>
            </div>
            <div className={`flex items-center gap-6 text-xs ${isDark ? 'text-white/30' : 'text-gray-400'}`}>
              <a href="#" className="hover:text-white/50 transition-colors">{t('landing.footerPrivacy')}</a>
              <a href="#" className="hover:text-white/50 transition-colors">{t('landing.footerTerms')}</a>
              <a
                href="https://wa.me/213667220994"
                target="_blank"
                rel="noopener noreferrer"
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                  isDark
                    ? 'bg-[#25D366]/20 text-[#25D366] hover:bg-[#25D366]/30'
                    : 'bg-[#25D366]/10 text-[#25D366] hover:bg-[#25D366]/20'
                }`}
              >
                <MessageCircle className="w-3.5 h-3.5" />
                WhatsApp
              </a>
              <div className={`flex items-center gap-1.5 text-xs ${isDark ? 'text-white/40' : 'text-gray-400'}`}>
                <Mail className="w-3.5 h-3.5" />
                <span>Email</span>
                <a
                  href="mailto:sanasupport1@gmail.com"
                  className={`transition-colors cursor-pointer ${
                    isDark ? 'text-[#6BD879] hover:text-[#6BD879]/80' : 'text-[#4CD964] hover:text-[#3ABE50]'
                  }`}
                >
                  sanasupport1@gmail.com
                </a>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {['en', 'fr', 'ar'].map(locale => (
                <button key={locale} onClick={() => i18n.changeLanguage(locale)}
                  className={`px-2.5 py-1 rounded text-[10px] font-semibold uppercase tracking-wider transition-colors cursor-pointer ${i18n.language === locale ? 'bg-[#4CD964] text-white' : 'text-gray-400 hover:text-gray-600 dark:text-white/40 dark:hover:text-white dark:hover:bg-white/5'}`}>{locale.toUpperCase()}</button>
              ))}
            </div>
          </div>
          <p className={`mt-8 text-center text-[10px] ${isDark ? 'text-white/20' : 'text-gray-400'}`}>{t('landing.footerCopyright')}</p>
        </div>
      </footer>

      <AnimatePresence>
        {screenshotLightbox && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="fixed inset-0 z-[100] flex items-center justify-center p-6"
            style={{ backgroundColor: 'rgba(0,0,0,0.85)' }}
            onClick={() => setScreenshotLightbox(null)}
          >
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              transition={{ duration: 0.25, ease: [0.25, 0.46, 0.45, 0.94] }}
              className="relative max-w-5xl w-full"
              onClick={(e) => e.stopPropagation()}
            >
              <img
                src={screenshotLightbox.src}
                alt={t(screenshotLightbox.labelKey)}
                className="w-full rounded-2xl shadow-2xl"
              />
              <div className="flex items-center justify-between mt-4">
                <span className="text-white/80 text-sm font-medium">{t(screenshotLightbox.labelKey)}</span>
                <button
                  onClick={() => setScreenshotLightbox(null)}
                  className="px-4 py-2 rounded-full bg-white/10 text-white/80 text-xs font-semibold tracking-wider uppercase hover:bg-white/20 transition-colors cursor-pointer"
                >
                  {t('common.close')}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <style>{`
        @keyframes marquee { from { transform: translateX(0); } to { transform: translateX(-50%); } }
        @keyframes marquee-reverse { from { transform: translateX(-50%); } to { transform: translateX(0); } }
        .animate-marquee { animation: marquee 40s linear infinite; }
        .animate-marquee-reverse { animation: marquee-reverse 40s linear infinite; }
        @media (prefers-reduced-motion: reduce) {
          .animate-marquee, .animate-marquee-reverse { animation: none; }
        }
      `}</style>
    </div>
  );
}
