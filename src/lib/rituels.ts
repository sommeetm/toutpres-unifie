export type RitualMode = "semaine" | "milieu" | "weekend" | "samedi" | "dimanche";

export interface RitualEdition {
  badge: string;
  subtitle: string;
  mode: RitualMode;
  dayWindowLabel: string;
}

export interface PollOption {
  id: string;
  label: string;
}

export interface WeeklyPoll {
  id: string;
  weekKey: string;
  question: string;
  options: PollOption[];
  closesLabel?: string;
}

export interface RitualFeaturedWalk {
  title: string;
  href: string;
  meta?: string;
}

export interface RitualFeaturedEvent {
  title: string;
  href: string;
  dateLabel?: string;
}

export interface RitualEphemeride {
  title: string;
  body: string;
  href?: string;
}

export function getRitualEdition(date = new Date()): RitualEdition {
  const day = date.getDay(); // 0 = dim, 1 = lun, ..., 6 = sam
  const hour = date.getHours();

  if (day === 1 || day === 2) {
    return {
      badge: "Cette semaine",
      subtitle: "À repérer dès maintenant",
      mode: "semaine",
      dayWindowLabel: "Lun – Ven",
    };
  }
  if (day === 3) {
    return {
      badge: "À mi-semaine",
      subtitle: "Idées pour les prochains jours",
      mode: "milieu",
      dayWindowLabel: "Mer – Dim",
    };
  }
  if (day === 4 || day === 5) {
    return {
      badge: "Ce week-end",
      subtitle: "À préparer pour samedi et dimanche",
      mode: "weekend",
      dayWindowLabel: "Sam – Dim",
    };
  }
  if (day === 6) {
    return {
      badge: "Aujourd'hui & demain",
      subtitle: "Profitez du week-end",
      mode: "samedi",
      dayWindowLabel: "Sam – Dim",
    };
  }
  if (hour >= 17) {
    return {
      badge: "Dès demain",
      subtitle: "Préparez votre semaine",
      mode: "semaine",
      dayWindowLabel: "Dès lundi",
    };
  }
  return {
    badge: "Aujourd'hui",
    subtitle: "Idées pour ce dimanche",
    mode: "dimanche",
    dayWindowLabel: "Dimanche",
  };
}

export const FALLBACK_POLL: WeeklyPoll = {
  id: "fallback-rituel",
  weekKey: "courante",
  question: "Pour vos prochaines sorties locales, vous préférez :",
  closesLabel: "Renouvelé chaque semaine",
  options: [
    { id: "balade", label: "Une balade au grand air" },
    { id: "marche", label: "Un marché ou événement local" },
    { id: "patrimoine", label: "Découvrir un village voisin" },
  ],
};

export const FALLBACK_EPHEMERIDE: RitualEphemeride = {
  title: "Un territoire plein de détours",
  body: "Chaque semaine, retrouvez ici un repère local, une curiosité de village ou une idée de halte à glisser dans votre prochaine sortie.",
  href: "/balades",
};
