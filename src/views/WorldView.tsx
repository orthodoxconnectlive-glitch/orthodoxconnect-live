import React, { useEffect, useState } from 'react';
import { useTheme } from '../context/ThemeContext';

// World Population Live (Hany, 2026-12-12): newborns, total people, world map.
// Numbers are the UN World Population Prospects 2024 estimate moving in real
// time (Jan 1 2026: 8,266,245,291 → Jan 1 2027: 8,335,111,500; 132.5M births
// and 63.6M deaths projected for 2026). No one counts every birth live.
const JAN1 = Date.UTC(2026, 0, 1);
const JAN2 = Date.UTC(2027, 0, 1);
const P0 = 8266245291;
const P1 = 8335111500;
const BIRTH_RATE = 132503469 / (365.25 * 86400); // ~4.2 / sec
const DEATH_RATE = 63637314 / (365.25 * 86400); // ~2.0 / sec

// Where babies are most likely being born (map coords, weighted by births).
const SPOTS: Array<[number, number]> = [
  [445, 140], [445, 140], [330, 175], [330, 175], [425, 125], [500, 180],
  [130, 105], [360, 130], [455, 95], [310, 150], [405, 160], [520, 120],
];

interface Dot { id: number; x: number; y: number; }

export function WorldView() {
  const { language } = useTheme();
  const ar = language === 'ar';
  const [now, setNow] = useState(Date.now());
  const [dots, setDots] = useState<Dot[]>([]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    let id = 0;
    const t = setInterval(() => {
      const s = SPOTS[Math.floor(Math.random() * SPOTS.length)];
      const dot: Dot = { id: ++id, x: s[0] + (Math.random() * 18 - 9), y: s[1] + (Math.random() * 14 - 7) };
      setDots((prev) => [...prev.slice(-14), dot]);
      setTimeout(() => setDots((prev) => prev.filter((d) => d.id !== dot.id)), 1400);
    }, 240);
    return () => clearInterval(t);
  }, []);

  const pop = P0 + (P1 - P0) * ((now - JAN1) / (JAN2 - JAN1));
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const secsToday = (now - midnight.getTime()) / 1000;
  const births = BIRTH_RATE * secsToday;
  const deaths = DEATH_RATE * secsToday;
  const fmt = new Intl.NumberFormat('en-US');

  const cards = [
    { label: ar ? 'مواليد اليوم' : 'Babies Born Today', value: fmt.format(Math.floor(births)), sub: ar ? 'حوالي ٤.٢ كل ثانية' : 'about 4.2 every second', color: 'text-emerald-400' },
    { label: ar ? 'وفيات اليوم' : 'Deaths Today', value: fmt.format(Math.floor(deaths)), sub: ar ? 'حوالي ٢ كل ثانية' : 'about 2.0 every second', color: 'text-rose-400' },
    { label: ar ? 'زيادة اليوم' : 'Net Growth Today', value: '+' + fmt.format(Math.floor(births - deaths)), sub: ar ? 'حوالي +١٨٩ ألف في اليوم' : 'about +189,000 a day', color: 'text-amber-400' },
  ];

  return (
    <div className="max-w-3xl mx-auto px-2 py-4">
      <div className="rounded-3xl bg-[#0b1026] border border-amber-500/30 shadow-2xl p-5 sm:p-8 text-center text-white">
        <div className="text-xs tracking-[0.2em] text-amber-300/80 font-semibold">
          {ar ? 'الناس الأحياء الآن في العالم' : 'PEOPLE ALIVE RIGHT NOW'}
        </div>
        <div className="text-4xl sm:text-6xl font-extrabold tabular-nums my-3">{fmt.format(Math.floor(pop))}</div>
        <div className="text-sm text-slate-300">
          {ar ? 'العالم بيزيد حوالي ٢.٢ إنسان كل ثانية' : 'growing by about 2.2 people every second'}
        </div>

        <svg viewBox="0 0 640 300" className="w-full h-auto my-5" aria-label="World map">
          <g fill="#1b2450" stroke="#3b4a8f" strokeWidth="1.5">
            <path d="M55 95 L95 60 L160 45 L205 60 L215 90 L185 115 L165 150 L140 165 L120 140 L95 150 L70 125 Z" />
            <path d="M150 175 L185 170 L210 200 L195 255 L170 285 L155 235 L140 200 Z" />
            <path d="M285 70 L330 55 L355 75 L340 100 L305 105 L285 90 Z" />
            <path d="M295 115 L345 110 L375 140 L360 210 L330 240 L305 195 L285 150 Z" />
            <path d="M360 55 L470 40 L545 65 L555 105 L505 130 L470 115 L450 150 L420 130 L390 150 L365 110 L350 80 Z" />
            <path d="M480 200 L545 195 L565 230 L520 255 L485 240 Z" />
          </g>
          {dots.map((d) => (
            <circle key={d.id} cx={d.x} cy={d.y} r="5" fill="#fbbf24" opacity="0.9">
              <animate attributeName="r" from="3" to="13" dur="1.4s" fill="freeze" />
              <animate attributeName="opacity" from="0.95" to="0" dur="1.4s" fill="freeze" />
            </circle>
          ))}
        </svg>

        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          {cards.map((c) => (
            <div key={c.label} className="rounded-2xl bg-white/5 border border-white/10 p-3">
              <div className="text-[11px] sm:text-xs text-slate-300">{c.label}</div>
              <div className={`text-lg sm:text-2xl font-bold tabular-nums ${c.color}`}>{c.value}</div>
              <div className="text-[10px] sm:text-[11px] text-slate-400">{c.sub}</div>
            </div>
          ))}
        </div>

        <p className="text-[11px] text-slate-400 mt-5 leading-relaxed">
          {ar
            ? 'النقط الذهبية بتلمع في الأماكن اللي غالبًا بيولد فيها أطفال دلوقتي. الأرقام تقدير الأمم المتحدة (UN World Population Prospects 2024) بيتحرك لحظة بلحظة — محدش بيعد كل مولود مباشرة.'
            : 'Golden dots flash where babies are most likely being born right now. Numbers are the UN estimate (World Population Prospects 2024) moving in real time — no one counts every birth live.'}
        </p>
      </div>
    </div>
  );
}
