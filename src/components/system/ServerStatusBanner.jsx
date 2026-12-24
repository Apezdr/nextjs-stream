import { connection } from 'next/server';
import { getSession } from '@src/lib/cachedAuth';
import { getSystemStatusFor } from '@src/utils/getProcessedSystemStatus';
import StatusBannerClient from './StatusBannerClient';

/**
 * Server component that fetches system status and renders the banner
 * Only renders for authenticated users when there's a non-normal status
 */
export default async function ServerStatusBanner() {
  // Live status, at request time only. Partial prefetching prerenders the
  // /list routes with the request's cookies, and the session check reads the
  // current time (better-auth's expiry check), which a prerender may not:
  // navigating to a title page raised "Blocking Route ... new Date()" in dev.
  // The layout already gives the banner its own <Suspense>.
  await connection();

  // Check authentication on server side
  const session = await getSession();
  
  // Only show for authenticated users
  if (!session || !session.user) {
    return null;
  }
  
  // TEMPORARY DEV MODE: Force show elevated notification for styling
  const DEVELOPMENT_MODE = process.env.NODE_ENV !== 'production';
  
  let statusInfo;
  
  if (DEVELOPMENT_MODE) {
    // Show mock elevated status for styling purposes
    statusInfo = {
      level: 'elevated',
      message: 'System resources are under increased load due to high user activity. Performance monitoring is active.',
      isIncidentActive: true,
      incidentStartedAt: '2026-01-31T02:05:00.000Z', // Static incident time for dev
      serverId: 'server2',
      isExample: true // the live status doesn't take its place while it is normal
    };
  } else {
    // Normal production logic
    let statusData;
    try {
      // A drive that is filling up shows a banner to admins only
      statusData = await getSystemStatusFor(session.user);
    } catch (error) {
      console.error('Error fetching system status in banner:', error);
      return null;
    }
    
    if (!statusData || 
        !statusData.servers || 
        statusData.servers.length === 0) {
      return null;
    }
    
    const worstLevel = statusData.overall?.level || 'normal';
    
    if (worstLevel === 'normal') {
      // A server that missed one check may be down. The banner stays ready, and
      // shows if the page's own checks (SystemStatusContext) miss it too.
      return statusData.servers.some((server) => server.checkMissed)
        ? <StatusBannerClient status={{ level: 'normal' }} />
        : null;
    }
    
    const statusLevels = ['normal', 'elevated', 'heavy', 'critical'];
    let incidentServer = null;
    
    for (const server of statusData.servers) {
      if (server.isIncidentActive) {
        if (!incidentServer || 
            statusLevels.indexOf(server.level) > statusLevels.indexOf(incidentServer.level)) {
          incidentServer = server;
        }
      }
    }
    
    const message = statusData.overall?.message || 
      (worstLevel === 'critical' ? 'Critical system load detected. Some features may be unavailable.' :
       worstLevel === 'heavy' ? 'System is experiencing heavy load. Performance may be affected.' :
       'System status unknown.');
    
    statusInfo = {
      level: worstLevel,
      message: incidentServer?.message || message,
      isIncidentActive: !!incidentServer,
      incidentStartedAt: incidentServer?.incidentStartedAt,
      serverId: incidentServer?.serverId
    };
  }
  
  // Pass this data to a client component that handles visibility state
  return <StatusBannerClient status={statusInfo} />;
}
