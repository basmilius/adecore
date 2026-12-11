import clsx from 'clsx';
import { useId, type CSSProperties, type ReactNode } from 'react';
import { AgentIcon } from '../../agents/AgentIcon';

/* One moving piece of the scene, at its place in the 160 by 104 drawing. Each is an element of its own and
   not a group of one SVG: only an HTML element's transform runs on the compositor, and a scene that moves on
   the main thread has the whole window composed again for every frame it plays. */
function Part({ x, y, width, height, className, children }: { x: number; y: number; width: number; height: number; className?: string; children: ReactNode }) {
    return (
        <div className={clsx('absolute', className)} style={{ left: x, top: y, width, height }}>
            <svg className="block overflow-visible" viewBox={`${x} ${y} ${width} ${height}`} width={width} height={height}>
                {children}
            </svg>
        </div>
    );
}

/* A line of the answer, typed out from the left. */
function Line({ y, width, step }: { y: number; width: number; step: 5 | 7 | 9 }) {
    return (
        <div className="chat-scene-line" style={{ top: y, width }}>
            <div className={`chat-scene-ink chat-scene-type-${step}`} />
        </div>
    );
}

/* A question goes out and the model answers. Its mark is the one accent here, so the typing dots stay neutral. */
export function ChatEmptyScene({ provider }: { provider: string }) {
    const gradient = useId();
    const style = { '--scene-fill': `url("#${gradient}")` } as CSSProperties;

    return (
        <div className="chat-scene" style={style} aria-hidden="true">
            <svg className="absolute" width="0" height="0">
                <defs>
                    <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0" style={{ stopColor: 'var(--scene-top)' }} />
                        <stop offset="1" style={{ stopColor: 'var(--scene-bottom)' }} />
                    </linearGradient>
                </defs>
            </svg>
            <div className="scene-loop absolute inset-0">
                <Part x={70} y={10} width={78} height={24} className="chat-scene-send">
                    <g className="scene-lift">
                        <rect className="scene-shape" x="70" y="10" width="78" height="24" rx="12" />
                    </g>
                    <path className="scene-text" d="M82 22h52" />
                </Part>
                <div className="scene-reveal-2 absolute" style={{ left: 11, top: 43, width: 20, height: 20 }}>
                    <AgentIcon kind={provider} size={20} className="block" />
                </div>
                <div className="chat-scene-typing absolute inset-0">
                    <Part x={39} y={50} width={6} height={6} className="chat-scene-bounce">
                        <circle className="scene-dot" cx="42" cy="53" r="2.5" />
                    </Part>
                    <Part x={49} y={50} width={6} height={6} className="chat-scene-bounce">
                        <circle className="scene-dot" cx="52" cy="53" r="2.5" />
                    </Part>
                    <Part x={59} y={50} width={6} height={6} className="chat-scene-bounce">
                        <circle className="scene-dot" cx="62" cy="53" r="2.5" />
                    </Part>
                </div>
                <Line y={51} width={102} step={5} />
                <Line y={64} width={88} step={7} />
                <Line y={77} width={60} step={9} />
            </div>
        </div>
    );
}
