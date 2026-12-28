import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/', width: 1200, height: 800 });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The highlighter unpacks its grammar engine with Response.bytes, which happy-dom 21 lacks.
const response = Response.prototype as { bytes?: () => Promise<Uint8Array> };
if (response.bytes === undefined) {
    response.bytes = async function (this: Response) {
        return new Uint8Array(await this.arrayBuffer());
    };
}
