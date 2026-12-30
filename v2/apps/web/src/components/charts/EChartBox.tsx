import { useEffect, useRef, useState } from "react";
import * as echarts from "echarts/core";
import { BarChart, CustomChart, LineChart, ScatterChart } from "echarts/charts";
import {
  AxisPointerComponent,
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  MarkLineComponent,
  TooltipComponent,
} from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import type { ECharts, EChartsCoreOption } from "echarts/core";
import { readChartTheme, type ChartTheme } from "./chartTheme";

echarts.use([
  BarChart,
  LineChart,
  ScatterChart,
  CustomChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  MarkLineComponent,
  MarkAreaComponent,
  AxisPointerComponent,
  SVGRenderer,
]);

interface EChartBoxProps {
  height: number;
  buildOption: (theme: ChartTheme) => EChartsCoreOption;
  className?: string;
  onChartClick?: (params: unknown) => void;
}

/**
 * Tree-shaken SVG ECharts container with zero-leak ResizeObserver & live dark-mode sync.
 */
export function EChartBox({ height, buildOption, className = "", onChartClick }: EChartBoxProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const instRef = useRef<ECharts | null>(null);
  const [theme, setTheme] = useState<ChartTheme>(() => readChartTheme());

  // Live dark-mode tracking via Tailwind `.dark` class on <html>
  useEffect(() => {
    if (typeof MutationObserver === "undefined") return;
    const obs = new MutationObserver(() => {
      setTheme((prev) => {
        const next = readChartTheme();
        return prev.isDark === next.isDark ? prev : next;
      });
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);

  // Init & dispose lifecycle + ResizeObserver (only resizes when visible)
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const chart = echarts.init(el, undefined, { renderer: "svg" });
    instRef.current = chart;

    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (el.offsetParent !== null && el.clientWidth > 0) {
              chart.resize();
            }
          })
        : null;
    ro?.observe(el);

    return () => {
      ro?.disconnect();
      chart.dispose();
      instRef.current = null;
    };
  }, []);

  // Update option whenever builder or theme changes
  useEffect(() => {
    const chart = instRef.current;
    if (!chart) return;
    chart.setOption(buildOption(theme), true);
  }, [buildOption, theme]);

  // Optional click handler for drill-down navigation
  useEffect(() => {
    const chart = instRef.current;
    if (!chart) return;
    chart.off("click");
    if (onChartClick) {
      chart.on("click", onChartClick);
    }
    return () => {
      chart.off("click");
    };
  }, [onChartClick]);

  return <div ref={hostRef} style={{ height }} className={`w-full ${className}`} />;
}
