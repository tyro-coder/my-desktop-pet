import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight } from '../components/Icons';
import '../styles/not-found.css';

export default function NotFound() {
  useEffect(() => {
    const previous = document.title;
    document.title = '页面走丢了 · 小宠 Animapet';
    return () => {
      document.title = previous;
    };
  }, []);

  return (
    <main className="nf">
      <div className="nf__glow" aria-hidden="true" />
      <div className="nf__card">
        <span className="nf__code serif" aria-hidden="true">
          404
        </span>
        <span className="eyebrow">LOST FRAME · 页面走丢了</span>
        <h1 className="serif">这一帧没有拍到。</h1>
        <p>
          页面可能换了位置，或从未存在过。可以回到首页看看，或去创作台生成一段新动作。
        </p>
        <div className="nf__actions">
          <Link to="/" className="btn">
            <span>回到首页</span>
            <span className="btn__icon">
              <ArrowUpRight width={17} height={17} />
            </span>
          </Link>
          <Link to="/studio" className="nf__link">
            前往创作台
          </Link>
        </div>
      </div>
    </main>
  );
}
