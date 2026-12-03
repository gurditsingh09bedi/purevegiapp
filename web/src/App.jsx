import { BusyOverlay, CartDrawer, Footer, Header, TabBar } from "./components.jsx";
import Account, { ResetPassword } from "./pages/Account.jsx";
import Book from "./pages/Book.jsx";
import BookingStatus from "./pages/BookingStatus.jsx";
import Checkout from "./pages/Checkout.jsx";
import Home from "./pages/Home.jsx";
import { Allergens, Privacy, Terms } from "./pages/Legal.jsx";
import { TableCheckout, TableMenu } from "./pages/Table.jsx";
import Track from "./pages/Track.jsx";
import { AppProvider, Link, usePath } from "./state.jsx";

function Routes() {
  const path = usePath();
  let page;
  let m;
  if (path === "/" || path === "") page = <Home />;
  else if (path === "/checkout") page = <Checkout />;
  else if (path === "/book") page = <Book />;
  else if (path === "/account") page = <Account />;
  else if (path === "/reset") page = <ResetPassword />;
  else if (path === "/privacy") page = <Privacy />;
  else if (path === "/terms") page = <Terms />;
  else if (path === "/allergens") page = <Allergens />;
  else if (path === "/t/checkout") page = <TableCheckout />;
  else if ((m = path.match(/^\/t\/([^/]+)$/))) page = <TableMenu key={m[1]} token={decodeURIComponent(m[1])} />;
  else if ((m = path.match(/^\/order\/(\d+)$/))) page = <Track key={m[1]} id={Number(m[1])} />;
  else if ((m = path.match(/^\/booking\/(\d+)$/))) page = <BookingStatus key={m[1]} id={Number(m[1])} />;
  else page = <div className="page narrow"><h1>Page not found</h1><Link to="/" className="btn primary">Go to the menu</Link></div>;

  return (
    <>
      <Header />
      <main>{page}</main>
      <Footer />
      {!path.startsWith("/t/") && <TabBar path={path} />}
      <CartDrawer />
      <BusyOverlay />
    </>
  );
}

export default function App() {
  return (
    <AppProvider>
      <Routes />
    </AppProvider>
  );
}
