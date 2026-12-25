import React from 'react';
import type { UserProfile } from '../features/auth/AuthContext';
import type { RoomSettings } from '../features/settings/types';
import { summariseRoomSettings, getWinRuleText } from '../features/settings/types';
import type { LastRoom } from '../features/room/useRoom';
import { stagger } from './AppViewShared';
import { useT } from '../features/i18n/language';
import { useIsOrca } from '../features/theme/uiStyle';
import { HomeLobbyMetaOrca } from './HomeLobbyMeta.orca';

export interface HomeLobbyMetaProps { user: UserProfile | null; error: string | null; onDismissError: () => void; lastRoom: LastRoom | null; onRejoin: () => void; onDismissLast: () => void; settings: RoomSettings; onOpenRules: () => void; }
const HomeLobbyMetaDefault: React.FC<HomeLobbyMetaProps> = ({ user, error, onDismissError, lastRoom, onRejoin, onDismissLast, settings, onOpenRules }) => { const t = useT(); return <><div className="home-lobby__intro flex flex-col items-center gap-3 pb-1 text-center"><h1 className="animate-pop-in" style={stagger(0)}><img src="/caro-title.webp" width={860} height={344} alt="" aria-hidden="true" className="mx-auto w-[min(82vw,430px)]" /><span className="sr-only">{t('home.title')}</span></h1><p className="animate-pop-in mx-auto max-w-md text-muted" style={stagger(1)}>{getWinRuleText()}</p>{(!user || user.isGuest) && <p className="chip animate-pop-in" style={stagger(2)}>{t('home.noAccount')}</p>}</div>{error && <div role="alert" className="home-lobby__notice flex flex-wrap items-center justify-between gap-2 rounded-md border border-danger bg-danger-soft p-3 text-xs font-medium text-danger"><span>{error}</span><button type="button" onClick={onDismissError} className="btn btn-secondary btn-sm">{t('home.dismiss')}</button></div>}{lastRoom && !error && <div role="status" className="home-lobby__notice flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-surface p-3 text-sm"><span className="text-ink">{t('home.leftRoomPre')}<span className="font-mono font-semibold text-accent-text">{lastRoom.roomId}</span>{lastRoom.hostName ? ` (${t('home.hostsRoom', { name: lastRoom.hostName })})` : ''}.</span><span className="flex gap-2"><button type="button" onClick={onRejoin} className="btn btn-primary btn-sm">{t('home.rejoin')}</button><button type="button" onClick={onDismissLast} className="btn btn-ghost btn-sm">{t('home.dismiss')}</button></span></div>}<div className="home-lobby__rules card animate-pop-in flex flex-wrap items-center justify-between gap-3 p-4 text-left" style={stagger(5)}><div className="flex flex-wrap items-center gap-2">{summariseRoomSettings(settings).map((fact) => <span key={fact.label} className="chip"><span>{fact.label}</span><span className="font-semibold text-ink">{fact.value}</span></span>)}</div><button type="button" onClick={onOpenRules} className="btn btn-secondary btn-sm ml-auto shrink-0">{t('home.changeRules')}</button></div></>; };

/** The lobby header in the app style in use (Orca: HomeLobbyMeta.orca.tsx). */
export const HomeLobbyMeta: React.FC<HomeLobbyMetaProps> = (props) =>
  useIsOrca() ? <HomeLobbyMetaOrca {...props} /> : <HomeLobbyMetaDefault {...props} />;
