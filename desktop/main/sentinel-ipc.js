import { listTraffic, detailTraffic, searchTraffic, exportTrafficFile } from '../../src/sentinel-traffic.js';
import { createMitmController } from '../../src/sentinel-mitm.js';
import { listReportTemplates, validateReportTemplate, renderReportHtml, exportReportHtml } from '../../src/sentinel-report-templates.js';
import { listVulnerabilities, submitVulnerability, reviewVulnerability, rankVulnerabilities, getNotifyConfig, saveNotifyConfig } from '../../src/sentinel-vuln-hub.js';
import { listSentinelWorklinks, resolveSentinelWorklink } from './sentinel-worklinks.js';

/** 只由主窗口的 solo 通道分发，测试可使用独立的数据目录。 */
export function createSentinelApi({ testProfile }) {
    const sentinelMitm = createMitmController();
    return {
        'sentinel.traffic.list': filters => listTraffic(filters || {}),
        'sentinel.traffic.detail': id => detailTraffic(id),
        'sentinel.traffic.search': filters => searchTraffic(filters || {}),
        'sentinel.traffic.export': (filters, format) => exportTrafficFile(filters || {}, format || filters?.format || 'json'),
        'sentinel.mitm.getConfig': () => sentinelMitm.getConfig(),
        'sentinel.mitm.saveConfig': input => sentinelMitm.saveConfig(input || {}),
        'sentinel.mitm.start': input => sentinelMitm.start(input),
        'sentinel.mitm.stop': () => sentinelMitm.stop(),
        'sentinel.mitm.status': () => sentinelMitm.status(),
        'sentinel.mitm.check': url => sentinelMitm.checkConnectivity(url),
        'sentinel.report.listTemplates': () => listReportTemplates(),
        'sentinel.report.validateTemplate': input => validateReportTemplate(input || {}),
        'sentinel.report.renderHtml': input => renderReportHtml(input || {}),
        'sentinel.report.export': input => exportReportHtml(input || {}),
        'sentinel.vuln.list': filters => listVulnerabilities(filters || {}),
        'sentinel.vuln.submit': input => {
            const result = submitVulnerability(input || {});
            return { ...result, vuln: result.item };
        },
        'sentinel.vuln.review': (ref, input) => typeof ref === 'object'
            ? reviewVulnerability(ref.id, { decision: ref.status || ref.decision || '', note: ref.reviewNote || ref.note, projectId: ref.projectId })
            : reviewVulnerability(ref, input || {}),
        'sentinel.vuln.rank': filters => rankVulnerabilities(filters || {}),
        'sentinel.vuln.getNotifyConfig': () => getNotifyConfig(),
        'sentinel.vuln.saveNotifyConfig': input => saveNotifyConfig(input || {}),
        'sentinel.worklink.list': filters => listSentinelWorklinks(filters || {}),
        'sentinel.worklink.resolve': ref => resolveSentinelWorklink(ref),
        'sentinel.model.test': spec => testProfile(spec || {}),
    };
}
